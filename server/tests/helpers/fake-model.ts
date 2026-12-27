// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A local OpenAI-compatible model for the client's Pi sessions in tests: it streams the reply
// `answer` gives for the person's newest message. Never a real provider.
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (part as { text?: string }).text ?? '').join('')
      : '';
export async function fakeModel(answer: (asked: string) => { text: string; delayMs?: number }) {
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}') as {
      model?: string;
      messages?: { role: string; content: unknown }[];
    };
    // The person's newest message (MyPi's notes about the project come as their own message).
    const asked = textOf(
      [...(body.messages ?? [])]
        .reverse()
        .find((m) => m.role === 'user' && !textOf(m.content).includes('MyPi remembers'))?.content,
    );
    const reply = answer(asked);
    if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta: unknown, finish: string | null = null) =>
      res.write(
        `data: ${JSON.stringify({ id: 'f', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
      );
    chunk({ role: 'assistant', content: reply.text });
    chunk({}, 'stop');
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
/** Make the fake model the default of the Pi agent in `home`. */
export async function useFakeModel(home: string, url: string) {
  const agent = join(home, '.pi', 'agent');
  await mkdir(agent, { recursive: true });
  await writeFile(
    join(agent, 'models.json'),
    JSON.stringify({
      providers: {
        fixture: {
          baseUrl: url,
          api: 'openai-completions',
          apiKey: 'fixture-local-only',
          models: [
            {
              id: 'fixture',
              name: 'Fixture',
              reasoning: false,
              input: ['text'],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 128000,
              maxTokens: 8192,
            },
          ],
        },
      },
    }),
  );
  await writeFile(
    join(agent, 'settings.json'),
    JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'fixture' }),
  );
}
