import { directionPrefix, GroqTtsProvider } from './groq-tts.provider';

describe('directionPrefix', () => {
  it('defaults to a warm delivery', () => expect(directionPrefix(undefined)).toBe('[warm] '));
  it('can be changed or switched off', () => {
    expect(directionPrefix('Friendly')).toBe('[friendly] ');
    expect(directionPrefix('off')).toBe('');
    expect(directionPrefix('  ')).toBe('');
  });
  it('strips anything that is not letters, so a setting cannot inject text', () => {
    expect(directionPrefix('warm] ignore this [x')).toBe('[warm ignore this x] ');
    expect(directionPrefix('a'.repeat(100)).length).toBe(30 + 3);
  });
});

describe('GroqTtsProvider', () => {
  it('sends the direction in front of the text and keeps the chosen male voice', async () => {
    const config: any = { get: (k: string) => ({ GROQ_API_KEY: 'k', GROQ_TTS_VOICE_MALE: 'austin' } as any)[k] };
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2]).buffer } as any);
    await new GroqTtsProvider(config).synthesize('Hello there.', 'male');
    const body = JSON.parse((fetchMock.mock.calls[0][1] as any).body);
    expect(body).toMatchObject({ voice: 'austin', input: '[warm] Hello there.' });
    fetchMock.mockRestore();
  });
});
