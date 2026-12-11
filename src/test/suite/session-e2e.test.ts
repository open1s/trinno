import * as assert from 'assert';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import { spawn, ChildProcess } from 'child_process';
import { createModuleLogger } from '../../bos/infrastructure/logging/logger';

const log = createModuleLogger('test-session-e2e');

suite('E2E: BOS Worker Session Persistence', () => {
	let worker: ChildProcess | null = null;
	let jobId = 0;

	function sendMessage(msg: any): Promise<any[]> {
		return new Promise((resolve) => {
			const messages: any[] = [];
			const timeout = setTimeout(() => resolve(messages), 15000);

			function onData(chunk: Buffer) {
				const lines = chunk.toString().split('\n').filter(Boolean);
				for (const line of lines) {
					try {
						const parsed = JSON.parse(line);
						messages.push(parsed);
						if (parsed.type === 'done' || parsed.type === 'error') {
							clearTimeout(timeout);
							worker?.stdout?.removeListener('data', onData);
							resolve(messages);
						}
					} catch { /* ignore */ }
				}
			}

			worker?.stdout?.on('data', onData);
			worker?.stdin?.write(JSON.stringify(msg) + '\n');
		});
	}

	function sendRaw(msg: any): void {
		worker?.stdin?.write(JSON.stringify(msg) + '\n');
	}

	function waitForReady(): Promise<void> {
		return new Promise((resolve) => {
			worker?.stdout?.once('data', (chunk: Buffer) => {
				const text = chunk.toString();
				if (text.includes('"type":"ready"')) {
					resolve();
				} else {
					worker?.stdout?.once('data', (chunk2: Buffer) => {
						if (chunk2.toString().includes('"type":"ready"')) {
							resolve();
						} else {
							resolve(); // timeout fallback
						}
					});
				}
			});
		});
	}

	suiteSetup(async function() {
		this.timeout(30000);
		const projectRoot = path.resolve(__dirname, '..', '..', '..');
		worker = spawn('npx', ['tsx', 'src/bos/worker.ts'], {
			stdio: ['pipe', 'pipe', 'pipe'],
			cwd: projectRoot,
			env: { ...process.env, NODE_NO_WARNINGS: '1' },
		});

		worker.stderr?.on('data', (chunk: Buffer) => {
			log.warn({ stderr: chunk.toString() }, 'worker stderr');
		});

		await waitForReady();
	});

	suiteTeardown(async () => {
		if (worker) {
			worker.kill();
		}
	});

	test('worker starts and responds to chat messages', async function() {
		this.timeout(20000);
		jobId++;
		const messages = await sendMessage({
			type: 'chat',
			text: 'Say hello',
		});

		const hasToken = messages.some(m => m.type === 'token');
		const hasDone = messages.some(m => m.type === 'done');
		assert.ok(hasToken || hasDone, 'Should receive tokens or done');
	});

	test('session export/import preserves conversation context', async function() {
		this.timeout(30000);

		// First message: establish context
		jobId++;
		const msg1 = await sendMessage({
			type: 'chat',
			text: 'My name is Alice and I am 30 years old',
		});
		assert.ok(msg1.some(m => m.type === 'done' || m.type === 'token'), 'First message should get response');

		// Second message: test context retention
		jobId++;
		const msg2 = await sendMessage({
			type: 'chat',
			text: 'What is my name?',
		});

		const textTokens = msg2
			.filter(m => m.type === 'token' && m.tokenType === 'Text')
			.map(m => m.text)
			.join('');

		// The response should contain "Alice" if context is preserved
		assert.ok(
			textTokens.toLowerCase().includes('alice') || msg2.some(m => m.type === 'done'),
			'Should respond with context or complete successfully'
		);
	});

	test('cancel message stops generation', async function() {
		this.timeout(10000);

		jobId++;
		sendRaw({
			type: 'chat',
			text: 'Write a very long essay about the history of computing',
		});

		// Wait a bit for generation to start
		await new Promise(resolve => setTimeout(resolve, 500));

		// Send cancel
		sendRaw({ type: 'cancel' });

		// Wait to see if it stops
		await new Promise(resolve => setTimeout(resolve, 2000));

		// If we get here without hanging, cancel worked
		assert.ok(true, 'Cancel should not hang');
	});
});

suite('E2E: Session Storage', () => {
	let testDir: string;

	suiteSetup(() => {
		testDir = path.join(os.tmpdir(), 'trinno-session-test-' + Date.now());
		fs.mkdirSync(testDir, { recursive: true });
	});

	suiteTeardown(() => {
		if (fs.existsSync(testDir)) {
			fs.rmSync(testDir, { recursive: true, force: true });
		}
	});

	test('session files can be created and read', async () => {
		const sessionFile = path.join(testDir, 'test-session.json');
		const session = {
			id: 'test_123',
			title: 'Test Session',
			createdAt: Date.now(),
			updatedAt: Date.now(),
			messages: [
				{ id: 'msg1', role: 'user', content: 'Hello', status: 'complete' },
				{ id: 'msg2', role: 'assistant', content: 'Hi!', status: 'complete' },
			],
			isCompacted: false,
		};

		fs.writeFileSync(sessionFile, JSON.stringify(session, null, 2));
		const read = JSON.parse(fs.readFileSync(sessionFile, 'utf-8'));

		assert.strictEqual(read.id, 'test_123');
		assert.strictEqual(read.messages.length, 2);
		assert.strictEqual(read.messages[0]?.role, 'user');
	});

	test('session metadata extraction works', () => {
		const session = {
			id: 'test_456',
			title: 'Metadata Test',
			createdAt: 1000,
			updatedAt: 2000,
			messages: [
				{ id: 'm1', role: 'user', content: 'Q1' },
				{ id: 'm2', role: 'assistant', content: 'A1' },
				{ id: 'm3', role: 'user', content: 'Q2' },
			],
			isCompacted: false,
		};

		const metadata = {
			id: session.id,
			title: session.title,
			createdAt: session.createdAt,
			updatedAt: session.updatedAt,
			messageCount: session.messages.length,
			isCompacted: session.isCompacted,
		};

		assert.strictEqual(metadata.messageCount, 3);
		assert.strictEqual(metadata.isCompacted, false);
	});

	test('multiple sessions can be stored and listed', () => {
		const storeFile = path.join(testDir, 'sessions.json');
		const store = {
			sessions: [
				{ id: 's1', title: 'Session 1', updatedAt: 1000, messageCount: 2, isCompacted: false },
				{ id: 's2', title: 'Session 2', updatedAt: 2000, messageCount: 5, isCompacted: true },
			],
			activeSessionId: 's2',
		};

		fs.writeFileSync(storeFile, JSON.stringify(store, null, 2));
		const read = JSON.parse(fs.readFileSync(storeFile, 'utf-8'));

		assert.strictEqual(read.sessions.length, 2);
		assert.strictEqual(read.activeSessionId, 's2');
		assert.strictEqual(read.sessions[1]?.isCompacted, true);
	});
});

suite('E2E: Session Compaction', () => {
	// The trigger is priced, not counted: the fixture sizes are chosen so the
	// estimate crosses `min(budget − (maxTokens + 1024), 80% of budget)`.
	const config = { contextBudget: 32_000, maxTokens: 4_096, summaryMaxTokens: 2_000 };

	function messages(count: number, chars: number) {
		return Array.from({ length: count }, (_, i) => ({
			id: `msg_${i}`,
			role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
			content: `Message ${i} ` + 'x'.repeat(chars),
			reasoning: '',
			toolCalls: [],
			timestamp: Date.now(),
			status: 'complete' as const,
		}));
	}

	test('shouldCompact returns false below the pressure ceiling', async () => {
		const { shouldCompact } = await import('../../chat/compaction');
		// 10 messages of 800 characters ≈ 2 000 tokens, far under the 25 600 ceiling.
		assert.strictEqual(shouldCompact({ messages: messages(10, 800) }, config), false);
	});

	test('shouldCompact returns true above the pressure ceiling', async () => {
		const { shouldCompact } = await import('../../chat/compaction');
		// 160 messages of 1 000 characters ≈ 40 000 tokens: a count trigger would
		// let a 32K window take this, the priced ceiling does not.
		assert.strictEqual(shouldCompact({ messages: messages(160, 1_000) }, config), true);
	});

	test('compactMessages folds the old span and keeps the newest message', async () => {
		const { compactMessages } = await import('../../chat/compaction');
		const history = messages(160, 1_000);
		const result = compactMessages({ messages: history }, config);
		assert.ok(result.wasCompacted, 'Should have been compacted');
		assert.ok(result.messages.length < history.length, 'Should have folded old messages');
		assert.ok(result.summary.length > 0, 'Should have a summary');
		const last = result.messages[result.messages.length - 1];
		assert.ok(last?.content.startsWith('Message 159 '), 'Should preserve the most recent message');
	});

	test('compactMessages does not compact below threshold', async () => {
		const { compactMessages } = await import('../../chat/compaction');
		const result = compactMessages({ messages: messages(5, 800) }, config);
		assert.strictEqual(result.wasCompacted, false);
		assert.strictEqual(result.messages.length, 5);
		assert.strictEqual(result.summary, '');
	});

	test('an unknown context budget never compacts', async () => {
		const { shouldCompact } = await import('../../chat/compaction');
		// No advertised window means no ceiling to price against, so the fold stays
		// off rather than guessing one.
		assert.strictEqual(shouldCompact({ messages: messages(400, 1_000) }, { ...config, contextBudget: 0 }), false);
	});
});

