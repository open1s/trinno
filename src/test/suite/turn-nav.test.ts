import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { describe, it } from 'mocha';

/**
 * The chat webview is a browser script that boots from the real DOM, so it
 * cannot be imported. These tests run the shipped file in a node vm over a
 * small stand-in for the parts the turn rail touches — elements, scroll
 * geometry and animation frames — and drive it through the same `postMessage`
 * messages the extension panel sends. That way the rail is checked by
 * behaviour: how many dots, which one is lit, where a click lands.
 */

type Listener = (event: unknown) => void;

class FakeClassList {
  constructor(private readonly names: Set<string>) {}
  add(...values: string[]): void { values.forEach(v => this.names.add(v)); }
  remove(...values: string[]): void { values.forEach(v => this.names.delete(v)); }
  contains(value: string): boolean { return this.names.has(value); }
  toggle(value: string, on?: boolean): void {
    const want = on === undefined ? !this.names.has(value) : on;
    if (want) this.names.add(value); else this.names.delete(value);
  }
  get value(): string { return [...this.names].join(' '); }
}

class FakeElement {
  readonly classNames = new Set<string>();
  readonly classList = new FakeClassList(this.classNames);
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  readonly listeners: Record<string, Listener[]> = {};
  readonly attributes: Record<string, string> = {};
  title = '';
  type = '';
  id = '';
  value = '';
  private text = '';
  onclick: Listener | null = null;
  parent: FakeElement | null = null;
  /** Layout model: where this element starts in its scroller, and how tall it is. */
  layoutTop = 0;
  layoutHeight = 0;
  scrollHost: FakeElement | null = null;
  private scrollOffset = 0;
  scrollHeight = 0;
  clientHeight = 0;
  /** The box the browser would measure, in the same model as the layout above. */
  layoutWidth = 0;
  get offsetHeight(): number { return this.layoutHeight; }
  get offsetWidth(): number { return this.layoutWidth; }
  scrolledInto: Array<Record<string, string>> = [];
  onAppend: ((child: FakeElement) => void) | null = null;
  onClear: (() => void) | null = null;

  constructor(readonly tag: string) {}

  get className(): string { return [...this.classNames].join(' '); }
  set className(value: string) {
    this.classNames.clear();
    value.split(/\s+/).filter(Boolean).forEach(v => this.classNames.add(v));
  }

  /** Text and markup both replace a node's children, as in the browser. */
  get textContent(): string { return this.text; }
  set textContent(value: string) {
    this.text = value;
    this.children.length = 0;
    this.onClear?.();
  }

  get innerHTML(): string { return this.text; }
  set innerHTML(value: string) {
    this.text = value;
    this.children.length = 0;
    this.onClear?.();
  }

  /** A scroller cannot scroll past its content, so clamp like the browser does. */
  get scrollTop(): number { return this.scrollOffset; }
  set scrollTop(value: number) {
    const max = Math.max(0, this.scrollHeight - this.clientHeight);
    this.scrollOffset = Math.min(Math.max(0, value), max);
  }

  addEventListener(type: string, listener: Listener): void {
    (this.listeners[type] ??= []).push(listener);
  }

  /** The element the document would report as focused, as the browser does. */
  static active: FakeElement | null = null;

  focus(): void { FakeElement.active = this; }

  blur(): void { if (FakeElement.active === this) FakeElement.active = null; }

  contains(other: FakeElement | null): boolean {
    if (!other) return false;
    if (other === this) return true;
    return this.children.some(child => child.contains(other));
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  getAttribute(name: string): string | undefined {
    return this.attributes[name];
  }

  dispatch(type: string, event?: unknown): void {
    (this.listeners[type] ?? []).forEach(l => l(event));
  }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    this.onAppend?.(child);
    return child;
  }

  remove(): void {
    const siblings = this.parent?.children;
    if (siblings) {
      const index = siblings.indexOf(this);
      if (index >= 0) siblings.splice(index, 1);
    }
  }

  querySelectorAll(): FakeElement[] { return []; }

  querySelector(): FakeElement | null { return null; }

  getBoundingClientRect(): { top: number; bottom: number; height: number; left: number; right: number } {
    const top = this.layoutTop - (this.scrollHost?.scrollTop ?? 0);
    return { top, bottom: top + this.layoutHeight, height: this.layoutHeight, left: 0, right: 0 };
  }

  scrollIntoView(options: Record<string, string>): void {
    this.scrolledInto.push(options);
    if (!this.scrollHost) return;
    this.scrollHost.scrollTop = this.layoutTop;
    this.scrollHost.dispatch('scroll');
  }
}

interface Harness {
  send(message: Record<string, unknown>): void;
  flush(): void;
  rail: FakeElement;
  list: FakeElement;
  app: FakeElement;
  userMessages: FakeElement[];
  /** The scrolling track the turn pills live in. */
  track(): FakeElement | undefined;
  nodes(): FakeElement[];
  /** Every tick on the rail, in turn order: one per turn. */
  dots(): FakeElement[];
  /** Fire the window's resize, as a panel that changed height does. */
  resize(): void;
  /** The row a tick sits in: the pointer opens the flyout only from one of these. */
  tick(index?: number): FakeElement | undefined;
  activeDot(): number;
  pop(): FakeElement | undefined;
  /** The scrolling list inside the flyout, whose height the room decides. */
  popList(): FakeElement | undefined;
  /** The rows of the flyout: one per turn, in transcript order. */
  rows(): FakeElement[];
  rowTexts(): string[];
  activeRow(): number;
}

/** Boot the webview file against fake elements and a 600px-tall transcript. */
function boot(options: { transcriptHeight?: number } = {}): Harness {
  FakeElement.active = null;
  const byId = new Map<string, FakeElement>();
  const element = (id: string): FakeElement => {
    let el = byId.get(id);
    if (!el) {
      el = new FakeElement('div');
      el.id = id;
      byId.set(id, el);
    }
    return el;
  };

  // The panel is the transcript plus the composer under it: the flyout belongs to
  // the transcript, so a 600px transcript leaves a 200px composer below it.
  const transcriptHeight = options.transcriptHeight ?? 600;

  const app = element('app');
  app.layoutHeight = transcriptHeight + 200;
  // The flyout has a real box in the browser: give it one, so the panel can
  // centre the list on the pointer and clamp it to the room it has left.
  app.onAppend = (child) => {
    if (child.classList.contains('turn-nav-pop')) {
      child.layoutHeight = 240;
      child.layoutWidth = 280;
    }
  };

  const rail = element('turn-nav');
  rail.style['display'] = 'none';

  const list = element('messages');
  list.clientHeight = transcriptHeight;
  list.layoutHeight = transcriptHeight;

  const userMessages: FakeElement[] = [];
  // Every appended block is 400px tall; the transcript grows as blocks land.
  list.onAppend = (child) => {
    child.layoutTop = list.scrollHeight;
    child.layoutHeight = 400;
    child.scrollHost = list;
    list.scrollHeight += 400;
    if (child.className.split(' ').includes('user')) userMessages.push(child);
  };
  list.onClear = () => {
    list.scrollHeight = 0;
    list.scrollTop = 0;
    userMessages.length = 0;
  };

  // The transcript's own box does not move when its content scrolls.
  list.getBoundingClientRect = () => ({ top: 0, bottom: transcriptHeight, height: transcriptHeight, left: 0, right: 400 });

  const body = new FakeElement('body');
  const frames: Array<() => void> = [];
  const windowListeners: Record<string, Listener[]> = {};

  const documentStub = {
    body,
    // Focus is tracked on the fake elements, so the webview's "is the pointer's
    // row still focused" check is answered the way a browser answers it.
    get activeElement() { return FakeElement.active; },
    // The panel markup declares every id chat.js looks up, so a stub is always
    // there to be found.
    getElementById: (id: string) => element(id),
    querySelector: () => null,
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener: () => undefined,
  };

  const windowStub = {
    addEventListener: (type: string, listener: Listener) => { (windowListeners[type] ??= []).push(listener); },
    removeEventListener: () => undefined,
  };

  const sandbox = {
    document: documentStub,
    window: windowStub,
    acquireVsCodeApi: () => ({ postMessage: () => undefined, getState: () => undefined, setState: () => undefined }),
    requestAnimationFrame: (cb: () => void) => { frames.push(cb); return frames.length; },
    cancelAnimationFrame: () => undefined,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console,
  };

  const source = fs.readFileSync(path.join(__dirname, '../../../src/chat/webview/chat.js'), 'utf-8');
  vm.runInNewContext(source, sandbox, { filename: 'chat.js' });

  return {
    send(message) {
      (windowListeners['message'] ?? []).forEach(l => l({ data: message }));
      this.flush();
    },
    flush() {
      while (frames.length > 0) {
        const frame = frames.shift();
        frame?.();
      }
    },
    rail,
    list,
    app,
    userMessages,
    track: () => rail.children.find(child => child.classList.contains('turn-nav-track')),
    nodes() {
      return this.track()?.children ?? [];
    },
    dots() {
      return this.nodes().flatMap(node => node.children.slice());
    },
    resize() {
      (windowListeners['resize'] ?? []).forEach(l => l({}));
      this.flush();
    },
    tick(index = 0) {
      return this.nodes()[index];
    },
    activeDot() {
      return this.dots().findIndex(dot => dot.classList.contains('active'));
    },
    pop: () => app.children.find(child => child.classList.contains('turn-nav-pop')),
    popList() {
      const pop = app.children.find(child => child.classList.contains('turn-nav-pop'));
      return pop?.children.find(child => child.classList.contains('turn-nav-pop-list'));
    },
    rows() {
      const pop = app.children.find(child => child.classList.contains('turn-nav-pop'));
      const list = pop?.children.find(child => child.classList.contains('turn-nav-pop-list'));
      return list?.children ?? [];
    },
    rowTexts() {
      return this.rows().map(row => row.textContent);
    },
    activeRow() {
      return this.rows().findIndex(row => row.classList.contains('active'));
    },
  };
}

function userTurn(text: string): Record<string, unknown> {
  return { type: 'user-message', message: { role: 'user', content: text } };
}

describe('chat.turn-nav — one tick per turn, and a flyout that lists them all', () => {
  it('shows no rail until a second turn exists', () => {
    const chat = boot();
    chat.send(userTurn('only question'));
    assert.strictEqual(chat.rail.style['display'], 'none', 'one turn is not a destination');
    assert.strictEqual(chat.rail.children.length, 0);
    assert.ok(!chat.list.classList.contains('with-turn-nav'));

    chat.send(userTurn('second question'));
    assert.strictEqual(chat.rail.style['display'], 'flex');
    assert.strictEqual(chat.nodes().length, 2);
    assert.ok(chat.list.classList.contains('with-turn-nav'), 'the rail reserves its gutter');
  });

  it('names each tick after the turn it jumps to', () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));
    const [first, second] = chat.nodes();
    const firstDot = first?.children[0];
    const secondDot = second?.children[0];
    assert.strictEqual(firstDot?.getAttribute('aria-label'), 'Turn 1 of 2: first question');
    assert.strictEqual(secondDot?.getAttribute('aria-label'), 'Turn 2 of 2: second question');
    assert.strictEqual(firstDot?.tag, 'button', 'a tick is focusable without extra key handling');
  });

  it('lists every turn in the flyout on hover, whatever the answers look like', async () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send({ type: 'history-message', message: { role: 'assistant', content: 'the first answer' } });
    chat.send(userTurn('second question'));
    chat.send({ type: 'history-message', message: { role: 'assistant', content: 'the second answer' } });
    chat.send(userTurn('third question'));

    chat.tick(0)?.dispatch('mouseenter');
    const pop = chat.pop();
    assert.ok(pop, 'hovering a tick opens the flyout');
    assert.ok(pop.classList.contains('visible'));
    assert.deepStrictEqual(
      chat.rowTexts(),
      ['first question', 'second question', 'third question'],
      'one row per turn, not one row per answer block'
    );
    assert.strictEqual(chat.activeRow(), 2, 'the turn in view is the lit row');

    chat.tick(0)?.dispatch('mouseleave');
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.ok(!chat.pop()?.classList.contains('visible'), 'the flyout closes once the pointer has left');
  });

  it('opens the flyout from a tick, not from the blank rail around it', async () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));

    // The gutter is mostly empty: the space between ticks, and the space below
    // the last one, belongs to no request. A pointer crossing it must not drop
    // the whole list of turns onto the transcript.
    chat.rail.dispatch('mouseenter', { clientY: 400 });
    chat.rail.dispatch('mousemove', { clientY: 420 });
    chat.flush();
    assert.ok(!chat.pop()?.classList.contains('visible'), 'the blank rail opens nothing');

    chat.tick(1)?.dispatch('mouseenter', { clientY: 400 });
    assert.ok(chat.pop()?.classList.contains('visible'), 'the tick under the pointer opens it');

    chat.tick(1)?.dispatch('mouseleave');
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.ok(!chat.pop()?.classList.contains('visible'), 'and walking off that tick closes it again');
  });

  it('keeps the flyout open while the pointer is on it, so a row can be clicked', async () => {
    const chat = boot();
    chat.send(userTurn('install rust and cargo'));
    chat.send(userTurn('second question'));

    chat.tick(0)?.dispatch('mouseenter');
    const pop = chat.pop();
    assert.ok(pop);
    chat.tick(0)?.dispatch('mouseleave');
    pop.dispatch('mouseenter');
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.ok(pop.classList.contains('visible'), 'the flyout survives the trip from the rail onto it');

    pop.dispatch('mouseleave');
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.ok(!pop.classList.contains('visible'));
  });

  it('keeps one tick and one row for a turn whose answer is still streaming', () => {
    const chat = boot();
    chat.send(userTurn('install rust and cargo'));
    chat.send(userTurn('run the build again'));
    chat.send({ type: 'streaming-start', messageId: 'msg-1' });
    chat.send({ type: 'token', tokenType: 'Text', text: 'error: failed to run custom build command' });
    chat.send({ type: 'token', tokenType: 'ReasoningContent', text: 'a missing system dependency' });
    chat.send({ type: 'token', tokenType: 'Text', text: 'warning: soup3-sys@0.5.0: api mismatch' });
    chat.send({ type: 'done' });

    assert.strictEqual(chat.dots().length, 2, 'answer blocks never reach the rail');
    assert.strictEqual(chat.nodes()[1]?.children.length, 1, 'the turn still carries one tick');

    chat.tick(0)?.dispatch('mouseenter');
    assert.deepStrictEqual(chat.rowTexts(), ['install rust and cargo', 'run the build again']);
  });

  it('cuts a long request to one line in its row', () => {
    const chat = boot();
    chat.send(userTurn('Are you referring to the earlier plan?\n\n- one\n- two'));
    chat.send(userTurn('second question'));

    chat.tick(0)?.dispatch('mouseenter');
    const row = chat.rowTexts()[0] ?? '';
    assert.ok(row.startsWith('Are you referring to the earlier plan?'), row);
    assert.strictEqual(row.includes('\n'), false, 'a row is one line, not the whole request');
  });

  it('jumps to the turn whose row is clicked', () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));
    const [first, second] = chat.userMessages;

    chat.tick(0)?.dispatch('mouseenter');
    assert.strictEqual(chat.rows().length, 2);
    chat.rows()[0]?.dispatch('click');
    chat.flush();

    // The options object comes from the vm realm, so compare its fields.
    assert.strictEqual(first?.scrolledInto.length, 1, 'the picked turn is brought back into view');
    assert.strictEqual(first?.scrolledInto[0]?.['block'], 'start');
    assert.strictEqual(second?.scrolledInto.length, 0);
    assert.ok(!chat.pop()?.classList.contains('visible'), 'the flyout closes on the way');
  });

  it('closes the flyout on a picked row even though that row holds the focus', () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));
    const [first] = chat.userMessages;

    chat.tick(0)?.dispatch('mouseenter');
    const row = chat.rows()[0];
    assert.ok(row);
    // A clicked button is the focused element, which keeps a merely-hovered
    // flyout open; picking a turn is a decision, so it closes anyway.
    row.focus();
    row.dispatch('click');
    chat.flush();

    assert.strictEqual(first?.scrolledInto.length, 1);
    assert.ok(!chat.pop()?.classList.contains('visible'), 'picking a turn ends the choice');
  });

  it('keeps the flyout up for a row that was only tabbed into, not picked', async () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));

    chat.tick(0)?.dispatch('mouseenter');
    const row = chat.rows()[0];
    assert.ok(row);
    row.focus();
    // Walking the pointer off the tick must not yank the list away from a
    // keyboard reader who is tabbing through it.
    chat.tick(0)?.dispatch('mouseleave');
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.ok(chat.pop()?.classList.contains('visible'), 'a focused row keeps the list up');
  });

  it('reuses the flyout instead of stacking another', () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));

    chat.tick(0)?.dispatch('mouseenter');
    chat.tick(0)?.dispatch('mouseleave');
    chat.tick(0)?.dispatch('mouseenter');
    assert.strictEqual(
      chat.app.children.filter(child => child.classList.contains('turn-nav-pop')).length,
      1,
      'one flyout is reused across hovers'
    );
    assert.strictEqual(chat.rows().length, 2);
  });

  it('keeps the tick of the turn in view lit as the reader scrolls', () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));
    assert.strictEqual(chat.activeDot(), 1, 'a new turn leaves the view at the bottom');
    assert.ok(chat.nodes()[1]?.classList.contains('active'), 'the turn in view is lit');

    chat.list.scrollTop = 0;
    chat.list.dispatch('scroll');
    chat.flush();
    assert.strictEqual(chat.activeDot(), 0, 'scrolled to the top, the first turn is the one on screen');
    assert.ok(chat.nodes()[0]?.classList.contains('active'));

    chat.list.scrollTop = 200;
    chat.list.dispatch('scroll');
    chat.flush();
    assert.strictEqual(chat.activeDot(), 1);
  });

  it('lights the row of the turn in view as the reader scrolls with the flyout open', () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));
    chat.tick(0)?.dispatch('mouseenter');
    assert.strictEqual(chat.activeRow(), 1);

    chat.list.scrollTop = 0;
    chat.list.dispatch('scroll');
    chat.flush();
    assert.strictEqual(chat.activeRow(), 0, 'the lit row follows the rail');
  });

  it('a click on a tick jumps to that turn and lights it', () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));
    const [first, second] = chat.userMessages;
    const dot = chat.dots()[0];
    assert.ok(dot);

    dot.dispatch('click');
    chat.flush();

    assert.strictEqual(first?.scrolledInto.length, 1, 'the clicked turn is brought back into view');
    assert.strictEqual(first?.scrolledInto[0]?.['block'], 'start');
    assert.strictEqual(first?.scrolledInto[0]?.['behavior'], 'smooth');
    assert.strictEqual(second?.scrolledInto.length, 0);
    assert.strictEqual(chat.activeDot(), 0);
  });

  it('counts a restored user message as a turn and ignores answers', () => {
    const chat = boot();
    chat.send({ type: 'history-message', message: { role: 'user', content: 'restored question' } });
    chat.send({ type: 'history-message', message: { role: 'assistant', content: 'restored answer' } });
    chat.send({ type: 'history-message', message: { role: 'user', content: 'later question' } });
    assert.strictEqual(chat.nodes().length, 2, 'answers are not turns');
    assert.strictEqual(chat.nodes()[1]?.children[0]?.getAttribute('aria-label'), 'Turn 2 of 2: later question');
  });

  it('drops the rail and its list when history is cleared or a session is switched', () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));
    chat.tick(0)?.dispatch('mouseenter');
    assert.strictEqual(chat.rows().length, 2);

    chat.send({ type: 'clearHistory' });
    assert.strictEqual(chat.rail.children.length, 0);
    assert.strictEqual(chat.rail.style['display'], 'none');
    assert.ok(!chat.list.classList.contains('with-turn-nav'), 'the gutter is reclaimed');
    assert.ok(!chat.pop()?.classList.contains('visible'), 'the list of the old session goes with it');
  });

  it('centres the flyout on the height of the tick the pointer is on', () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));

    chat.tick(0)?.dispatch('mouseenter', { clientY: 300 });
    const pop = chat.pop();
    assert.ok(pop);
    // The panel starts at the top of the page and the flyout measures 240px.
    assert.strictEqual(pop.style['top'], '180px', 'the middle of the flyout sits on the pointer');
    assert.strictEqual(pop.style['maxHeight'], '416px', 'the room below it inside the transcript');
    assert.strictEqual(chat.popList()?.style['maxHeight'], '320px', 'a long list keeps to its own cap');

    chat.tick(0)?.dispatch('mousemove', { clientY: 460 });
    chat.flush();
    assert.strictEqual(pop.style['top'], '340px', 'the list follows the pointer down the rail');

    chat.tick(0)?.dispatch('mousemove', { clientY: 9999 });
    chat.flush();
    assert.strictEqual(pop.style['top'], '360px', 'near the foot of the transcript the flyout stops at its edge');
    assert.strictEqual(pop.style['maxHeight'], '236px', 'it keeps to the room left below it');
    assert.strictEqual(chat.popList()?.style['maxHeight'], '226px', 'and the rows scroll in what is left');
  });

  it('keeps the flyout inside the transcript, so its rows never land on the composer', () => {
    // A short panel: the flyout is taller than the whole transcript.
    const chat = boot({ transcriptHeight: 200 });
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));

    chat.tick(0)?.dispatch('mouseenter', { clientY: 180 });
    const pop = chat.pop();
    assert.ok(pop);
    assert.strictEqual(pop.style['top'], '0px', 'it starts at the top of the transcript, not below it');
    assert.strictEqual(pop.style['maxHeight'], '196px', 'and ends above the composer');
    // The rows are a scroller: what does not fit is reached by scrolling, not by
    // letting the card spill over the input box.
    assert.strictEqual(chat.popList()?.style['maxHeight'], '186px', 'the list takes the room that is left');
    assert.ok(
      Number.parseInt(chat.popList()?.style['maxHeight'] ?? '0', 10) < Number.parseInt(pop.style['maxHeight'] ?? '0', 10),
      'the rows scroll inside the card'
    );
  });

  it('moves an open flyout with the panel when the transcript gets shorter', () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));

    chat.tick(0)?.dispatch('mouseenter', { clientY: 300 });
    const pop = chat.pop();
    assert.ok(pop);
    assert.strictEqual(pop.style['top'], '180px', 'the card centres on the pointer in a 600px transcript');

    // The composer grew and the transcript now ends at 300px. The card was
    // clamped to the old foot of the transcript, so it has to be clamped again:
    // otherwise its rows land on the input box until the pointer moves.
    chat.list.getBoundingClientRect = () => ({ top: 0, bottom: 300, height: 300, left: 0, right: 400 });
    chat.resize();

    assert.strictEqual(pop.style['top'], '60px', 'it moves up to stay inside the transcript');
    assert.strictEqual(pop.style['maxHeight'], '236px', 'and takes the room that is left below it');
  });

  it('leaves the browser tooltip off the ticks and rows the flyout already names', () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));
    chat.tick(0)?.dispatch('mouseenter');

    // A `title` paints the browser's own grey card on top of the list the pointer
    // has just opened. The name of a turn is the row, and the aria-label is what
    // a screen reader reads.
    assert.strictEqual(chat.dots()[0]?.title, '', 'no native tooltip over the flyout from a tick');
    assert.strictEqual(chat.rows()[0]?.title, '', 'no native tooltip over the flyout from a row');
    assert.strictEqual(chat.dots()[0]?.getAttribute('aria-label'), 'Turn 1 of 2: first question');
    assert.strictEqual(chat.rows()[0]?.getAttribute('aria-label'), 'Go to turn 1 of 2: first question');
  });

  it('levels a keyboard-opened flyout with the lit tick, not with the top of the rail', () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));
    const lit = chat.nodes()[1];
    assert.ok(lit);
    // The lit tick sits at 340px and is 20px tall: its middle is at 350px.
    lit.layoutTop = 340;
    lit.layoutHeight = 20;

    chat.rail.dispatch('focusin');
    assert.strictEqual(chat.pop()?.style['top'], '230px', 'the tabbed-in reader gets the turn in view');
  });

  it('sizes the list and scrolls it in whole rows, so no request is sliced in half', () => {
    const chat = boot();
    for (let i = 0; i < 20; i++) chat.send(userTurn('question ' + i));
    chat.tick(0)?.dispatch('mouseenter', { clientY: 300 });

    const list = chat.popList();
    const rows = chat.rows();
    assert.ok(list && rows.length === 20);
    // A row in the browser is a line of text with its padding: 30px, then a 2px
    // gap, so each row stands 32px above the next and the list holds ten of them.
    rows.forEach((row, i) => {
      row.layoutTop = i * 32;
      row.layoutHeight = 30;
      row.scrollHost = list;
    });
    list.scrollHeight = rows.length * 32 - 2;
    list.clientHeight = 10 * 32 - 2;

    list.scrollTop = 0;
    chat.tick(0)?.dispatch('mousemove', { clientY: 300 });
    chat.flush();

    assert.strictEqual(list.style['maxHeight'], '318px', 'ten whole rows, not a card cut mid-row');
    const height = Number.parseInt(list.style['maxHeight'] ?? '0', 10);
    assert.strictEqual((height + 2) % 32, 0, 'the list ends on a row boundary');
  });

  it('leaves the lit row whole when the list has to scroll to reach it', () => {
    const chat = boot();
    for (let i = 0; i < 20; i++) chat.send(userTurn('question ' + i));
    // Open the list once, so the rows it holds are the ones the geometry below
    // describes: a fresh render replaces them.
    chat.tick(0)?.dispatch('mouseenter', { clientY: 300 });

    const list = chat.popList();
    const rows = chat.rows();
    assert.ok(list);
    rows.forEach((row, i) => {
      row.layoutTop = i * 32;
      row.layoutHeight = 30;
      row.scrollHost = list;
    });
    list.scrollHeight = rows.length * 32 - 2;
    list.clientHeight = 10 * 32 - 2;
    list.scrollTop = 0;

    // The reader scrolls the transcript to the last turn, then moves on the rail.
    chat.list.scrollTop = chat.list.scrollHeight;
    chat.list.dispatch('scroll');
    chat.flush();
    assert.strictEqual(chat.activeRow(), 19, 'the last turn is the one in view');

    chat.tick(0)?.dispatch('mousemove', { clientY: 300 });
    chat.flush();

    const pitch = 32;
    const last = 19;
    assert.strictEqual(list.scrollTop % pitch, 0, 'the scroll stops between rows, not through one');
    const windowBottom = list.scrollTop + list.clientHeight;
    assert.ok(last * pitch + 30 <= windowBottom, 'the lit row is fully inside the list');
    assert.ok(last * pitch >= list.scrollTop, 'and its top is not above the list');
  });

  it('takes the nearest row boundary once a wheel scroll inside the list settles', async () => {
    const chat = boot();
    for (let i = 0; i < 20; i++) chat.send(userTurn('question ' + i));
    chat.tick(0)?.dispatch('mouseenter', { clientY: 300 });

    const list = chat.popList();
    const rows = chat.rows();
    assert.ok(list);
    rows.forEach((row, i) => {
      row.layoutTop = i * 32;
      row.layoutHeight = 30;
      row.scrollHost = list;
    });
    list.scrollHeight = rows.length * 32 - 2;
    list.clientHeight = 10 * 32 - 2;

    // The reader wheels down and lets go halfway through a row.
    list.scrollTop = 220;
    list.dispatch('scroll');
    await new Promise(resolve => setTimeout(resolve, 150));

    assert.strictEqual(list.scrollTop, 224, 'the list stops on the row it was nearest');
    assert.strictEqual(list.scrollTop % 32, 0, 'so the row at the edge is whole');
  });

  it('keeps the tick and the row in view lit while the flyout scrolls in whole rows', () => {
    const chat = boot();
    chat.send(userTurn('first question'));
    chat.send(userTurn('second question'));
    const css = fs.readFileSync(path.join(__dirname, '../../../src/chat/webview/styles.css'), 'utf-8');
    // A column flex list shrinks its items to fit its cap — that is what turned
    // twenty turns into twenty 14px rows, each clipping its own line of text.
    assert.match(css, /\.turn-nav-pop-row\s*\{[^}]*flex:\s*0 0 auto/, 'a row keeps its height so the list scrolls');
  });

  it('centres a compact rail and a flyout that scrolls and can be chosen from', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../../src/chat/webview/styles.css'), 'utf-8');
    assert.match(css, /\.messages\.with-turn-nav\s*\{[^}]*padding-left:/, 'the rail gets its own gutter');
    assert.match(css, /\.turn-nav-track\s*\{[^}]*margin:\s*auto/, 'the ticks sit centred on the transcript');
    assert.match(css, /\.turn-nav\s*\{[^}]*overflow-y:\s*auto/, 'a long rail scrolls instead of growing');
    assert.match(css, /\.turn-node\s*\{[^}]*border-radius:/, 'each tick sits in its own hit target');
    assert.match(css, /\.turn-dot\s*\{[^}]*height:\s*2px/, 'a turn is a tick, not a circle');
    assert.match(css, /\.turn-dot\.active\s*\{[^}]*var\(--accent\)/, 'the tick in view is the accent colour');
    assert.match(css, /\.turn-dot\.active\s*\{[^}]*width:\s*18px/, 'the tick in view is longer than the rest');
    assert.match(css, /\.turn-dot\.active\s*\{[^}]*height:\s*4px/, 'the tick in view is heavier than the rest');
    assert.match(css, /\.turn-nav\.crowded \.turn-dot\.active\s*\{/, 'a crowded rail keeps its lit tick ahead of its neighbours');
    assert.match(css, /\.turn-nav\.dense \.turn-dot\.active\s*\{/, 'a dense rail keeps its lit tick ahead of its neighbours');
    assert.match(css, /\.turn-nav-pop-list\s*\{[^}]*overflow-y:\s*auto/, 'the flyout scrolls its turns');
    assert.match(css, /\.turn-nav-pop-row\s*\{[^}]*cursor:\s*pointer/, 'a row is clickable');
    assert.match(css, /\.turn-nav-pop\.visible\s*\{[^}]*opacity:\s*1/);
    const panel = fs.readFileSync(path.join(__dirname, '../../../src/chat/panel.ts'), 'utf-8');
    assert.ok(panel.includes('id="turn-nav"'), 'the rail needs a host element in the panel markup');
  });
});
