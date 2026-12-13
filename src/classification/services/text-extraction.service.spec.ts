import { TextExtractionService } from './text-extraction.service';

// pdfjs-dist is an ES module that Jest cannot load here, so a fake document with readable text on every page stands in for it.
const mockPages = jest.fn();
jest.mock(
  'pdfjs-dist/legacy/build/pdf.mjs',
  () => ({
    getDocument: () => ({
      promise: Promise.resolve({
        numPages: 30,
        getPage: async (n: number) => {
          mockPages(n);
          return {
            getTextContent: async () => ({
              items: [
                {
                  str: `Readable sentence on page number ${n} of the study notes.`,
                },
              ],
            }),
          };
        },
      }),
    }),
  }),
  { virtual: true },
);

describe('TextExtractionService PDF page limit', () => {
  const service = new TextExtractionService({} as never);
  const pdf = Buffer.from('%PDF-1.4 fake');
  beforeEach(() => mockPages.mockClear());

  it('reads the first 20 pages by default, as the classification feature always has', async () => {
    const result = await service.extractText(pdf, 'application/pdf');
    expect(result.text).toContain('page number 20 of');
    expect(result.text).not.toContain('page number 21 of');
    expect(mockPages).toHaveBeenCalledTimes(20);
  });

  it('reads more when the caller asks for a higher limit', async () => {
    const result = await service.extractText(pdf, 'application/pdf', {
      pdfPageLimit: 400,
    });
    expect(result.text).toContain('page number 21 of');
    expect(result.text).toContain('page number 30 of');
    expect(result.method).toBe('PDF_TEXT_LAYER');
    expect(mockPages).toHaveBeenCalledTimes(30);
  });

  it('honours a smaller limit and ignores a nonsense one', async () => {
    expect(
      (await service.extractText(pdf, 'application/pdf', { pdfPageLimit: 3 }))
        .text,
    ).not.toContain('page number 4 of');
    mockPages.mockClear();
    expect(
      (await service.extractText(pdf, 'application/pdf', { pdfPageLimit: 0 }))
        .text,
    ).toContain('page number 1 of');
    expect(mockPages).toHaveBeenCalledTimes(1);
  });
});
