import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiService, Source } from './ai.service';

/** A book found in a metadata provider (facts, not AI). */
export interface BookCandidate {
  source: 'Google Books' | 'Open Library';
  title: string;
  authors: string[];
  pageCount?: number;
  categories: string[];
  language?: string;
  description?: string;
  isbn?: string;
  cover?: string;
  publisher?: string;
  publishedDate?: string;
}

/** What Gemini found on the web about the book's structure. Always labelled as AI in the UI. */
export interface BookContext {
  found: boolean;
  edition?: string;
  description?: string;
  category?: string;
  topics: string[];
  chapters: { title: string; startPage?: number }[];
  pageNumbers: boolean;
  notes: string[];
  sources: Source[];
}

interface AiAnswer {
  found?: boolean;
  edition?: string;
  description?: string;
  category?: string;
  topics?: unknown;
  chapters?: { title?: unknown; startPage?: unknown }[];
  pageNumbersSource?: string | null;
  notes?: string;
}

interface Summary {
  description?: string;
  category?: string;
  topics?: unknown;
}

/** Raw material gathered from free sources before the AI sees anything. */
interface Gathered {
  chapters: { title: string; startPage?: number }[];
  edition?: string;
  texts: { label: string; text: string }[];
  sources: Source[];
}

const OL_HEADERS = { 'user-agent': 'Bindgram/0.1 (personal reading companion)' };

const SUMMARY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    description: { type: 'STRING', description: '2-3 sentences in your own words, or "" if the sources are too thin.' },
    category: { type: 'STRING', description: 'One broad category, e.g. "Psychology", or "".' },
    topics: { type: 'ARRAY', items: { type: 'STRING' }, description: '3-8 main subjects, short phrases. Empty if unknown.' },
  },
  required: ['description', 'category', 'topics'],
};

const SUMMARY_SYSTEM = `You help a reader set up a non-fiction book they own in a reading app.
You are given source material about the book (catalogue descriptions, an encyclopedia summary, its table of contents).
Rules:
- Use ONLY the source material. Do not add facts from memory. If the sources are too thin, return "" or empty lists.
- description: 2-3 sentences in your own words: what the book covers and its approach. No quotations, no marketing language.
- category: one broad subject. topics: 3-8 main subjects, short phrases.`;

export const LANG: Record<string, string> = { en: 'English', hi: 'Hindi', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', ja: 'Japanese', zh: 'Chinese', ru: 'Russian', ar: 'Arabic', bn: 'Bengali', ta: 'Tamil', te: 'Telugu', mr: 'Marathi', eng: 'English', hin: 'Hindi', spa: 'Spanish', fre: 'French', ger: 'German' };

const SEARCH_SYSTEM = `You help a reader set up a non-fiction book they own in a reading app. Use Google Search to find facts about the exact book.
Rules:
- Only report a table of contents you actually found in a source (publisher page, retailer "look inside", library catalogue, author site). Never guess or reconstruct chapter titles. If you can't find one, return an empty "chapters" list and set found accordingly.
- Include startPage only when a source gives page numbers for a specific edition; otherwise null. Page numbers differ between editions.
- The description must be 2-3 sentences in your own words: what the book covers and its approach. No quotations, no spoilers of conclusions, no marketing language.
- "topics": 3-8 main subjects the book covers, short phrases.
- Output ONLY a JSON object in a \`\`\`json code block with keys: found (boolean), edition (string: which edition the contents/pages refer to, or ""), description (string), category (string, e.g. "Psychology"), topics (string[]), chapters ([{ "title": string, "startPage": number|null }]), pageNumbersSource (string|null), notes (string: anything the reader should double-check, or "").`;

@Injectable()
export class BookLookupService {
  private readonly logger = new Logger(BookLookupService.name);

  private readonly googleKey?: string;

  constructor(
    private readonly ai: AiService,
    config: ConfigService,
  ) {
    this.googleKey = config.get<string>('GOOGLE_BOOKS_API_KEY') || undefined;
  }

  /** Google Books API URL; the optional key lifts the low keyless quota. */
  googleUrl(path: string, params: Record<string, string> = {}): string {
    const q = new URLSearchParams(params);
    if (this.googleKey) q.set('key', this.googleKey);
    const qs = q.toString();
    return `https://www.googleapis.com/books/v1/${path}${qs ? `?${qs}` : ''}`;
  }

  /** Metadata candidates from Google Books, falling back to Open Library. No AI involved. */
  async candidates(title: string, author?: string, isbn?: string): Promise<BookCandidate[]> {
    const google = await this.googleBooks(title, author, isbn).catch((e) => {
      this.logger.warn(`Google Books failed: ${(e as Error).message}`);
      return [];
    });
    if (google.length) return google;
    return this.openLibrary(title, author, isbn).catch((e) => {
      this.logger.warn(`Open Library failed: ${(e as Error).message}`);
      return [];
    });
  }

  /** Set after Gemini refuses search grounding (e.g. a free key without it), to skip retrying for a while. */
  private searchUnavailableUntil = 0;

  /**
   * Book context: the table of contents from a real source (Open Library edition records, or a
   * search-grounded Gemini answer when the key allows it) — never written by the AI — plus a
   * description, category and topics the AI writes only from gathered source text.
   */
  async context(book: {
    title: string;
    authors: string[];
    isbn?: string;
    publisher?: string;
    publishedDate?: string;
    pageCount?: number;
    description?: string;
  }, opts: { known?: { chapters: { title: string; startPage?: number }[]; edition?: string; sources: Source[] }; summarize?: boolean } = {}): Promise<BookContext> {
    const g = await this.gather(book, Boolean(opts.known));
    if (opts.known) {
      g.chapters = opts.known.chapters;
      g.edition = opts.known.edition;
      g.sources.unshift(...opts.known.sources);
    }
    const notes: string[] = [];
    let chapters = g.chapters;
    let edition = g.edition;
    let found = chapters.length > 0;

    // No contents in the catalogue: let Gemini search the web, if this key can.
    if (!found && Date.now() > this.searchUnavailableUntil) {
      try {
        const web = await this.searchContents(book);
        if (web.chapters.length) {
          chapters = web.chapters;
          edition = web.edition ?? edition;
          found = true;
        }
        g.sources.push(...web.sources);
        if (web.description) g.texts.push({ label: 'Web search summary', text: web.description });
      } catch (err) {
        const status = (err as { status?: number }).status;
        if (status === 503 || status === 502) this.searchUnavailableUntil = Date.now() + 60 * 60_000;
        this.logger.warn(`Search-grounded lookup unavailable: ${(err as Error).message}`);
      }
    }

    // Distrust page numbers that don't increase or run past the book.
    const paged = chapters.filter((c) => c.startPage);
    const increasing = paged.every((c, i) => i === 0 || (c.startPage as number) > (paged[i - 1].startPage as number));
    const inRange = !book.pageCount || paged.every((c) => (c.startPage as number) <= book.pageCount! + 20);
    let pageNumbers = paged.length >= 2;
    if (paged.length && (!increasing || !inRange)) {
      chapters = chapters.map((c) => ({ title: c.title }));
      pageNumbers = false;
      notes.push("Page numbers in the source didn't look reliable, so they were left out. Add them from your copy.");
    }
    if (pageNumbers) notes.push(`Page numbers are for ${edition ?? 'one edition'}. Check them against your copy — editions differ.`);
    if (!found) notes.push('No published table of contents was found. You can type it in from your copy.');

    // The AI only summarises what was gathered.
    let summary: Summary = {};
    if (book.description) g.texts.unshift({ label: 'Catalogue description', text: book.description.slice(0, 3000) });
    if (chapters.length) g.texts.push({ label: 'Table of contents', text: chapters.map((c) => c.title).join('\n').slice(0, 3000) });
    if (opts.summarize === false || !this.ai.enabled) {
      // No AI: the reader still gets the catalogue facts and contents.
    } else if (g.texts.length) {
      const prompt = [
        `Book: "${book.title}"${book.authors.length ? ` by ${book.authors.join(', ')}` : ''}`,
        ...g.texts.map((t) => `--- ${t.label} ---\n${t.text}`),
      ].join('\n\n');
      try {
        summary = (await this.ai.json<Summary>({ system: SUMMARY_SYSTEM, prompt, schema: SUMMARY_SCHEMA })).data;
      } catch (err) {
        this.logger.warn(`Book summary skipped: ${(err as Error).message}`);
        notes.push('The AI was busy, so topics and category were skipped. Try "Refresh details" later.');
      }
    } else {
      notes.push("We couldn't find a description of this book, so none was written.");
    }

    return {
      found,
      edition,
      description: typeof summary.description === 'string' ? summary.description.trim().slice(0, 1500) || undefined : undefined,
      category: typeof summary.category === 'string' ? summary.category.trim().slice(0, 80) || undefined : undefined,
      topics: Array.isArray(summary.topics) ? summary.topics.filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean).slice(0, 8) : [],
      chapters: chapters.slice(0, 150),
      pageNumbers,
      notes,
      sources: dedupe(g.sources).slice(0, 8),
    };
  }

  /** Open Library editions (often with a table of contents) and the work description, plus Wikipedia. */
  private async gather(book: { title: string; authors: string[]; isbn?: string }, skipContents = false): Promise<Gathered> {
    const out: Gathered = { chapters: [], texts: [], sources: [] };
    const [ol, wiki] = await Promise.all([
      (skipContents ? Promise.resolve(null) : this.olContents(book)).catch((e) => {
        this.logger.warn(`Open Library contents failed: ${(e as Error).message}`);
        return null;
      }),
      this.wikipedia(book).catch(() => null),
    ]);
    if (ol) {
      out.chapters = ol.chapters;
      out.edition = ol.edition;
      if (ol.description) out.texts.push({ label: 'Open Library description', text: ol.description });
      out.sources.push(...ol.sources);
    }
    if (wiki) {
      out.texts.push({ label: 'Wikipedia summary', text: wiki.text });
      out.sources.push(wiki.source);
    }
    return out;
  }

  async olJson<T>(path: string): Promise<T> {
    const res = await fetch(`https://openlibrary.org${path}`, { headers: OL_HEADERS, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
    return (await res.json()) as T;
  }

  private async olContents(book: { title: string; authors: string[]; isbn?: string }) {
    const params = new URLSearchParams({ limit: '3', fields: 'key,title,edition_key,cover_edition_key' });
    if (book.isbn) params.set('isbn', book.isbn.replace(/[^0-9Xx]/g, ''));
    else {
      params.set('title', book.title);
      if (book.authors[0]) params.set('author', book.authors[0]);
    }
    let search = await this.olJson<{ docs?: { key?: string; edition_key?: string[]; cover_edition_key?: string }[] }>(`/search.json?${params}`);
    if (!search.docs?.length && book.isbn) {
      // The ISBN may not be catalogued: fall back to title + author.
      const p2 = new URLSearchParams({ limit: '3', fields: 'key,title,edition_key,cover_edition_key', title: book.title });
      if (book.authors[0]) p2.set('author', book.authors[0]);
      search = await this.olJson(`/search.json?${p2}`);
    }
    const doc = search.docs?.[0];
    if (!doc?.key) return null;

    const sources: Source[] = [{ title: 'Open Library', url: `https://openlibrary.org${doc.key}` }];
    const work = await this.olJson<{ description?: string | { value?: string } }>(`${doc.key}.json`).catch(() => null);
    const description = typeof work?.description === 'string' ? work.description : work?.description?.value;

    // Check a handful of editions for a table of contents (preferring the ISBN's own edition).
    const keys = [doc.cover_edition_key, ...(doc.edition_key ?? [])].filter((k): k is string => Boolean(k));
    const editionPaths = [...(book.isbn ? [`/isbn/${book.isbn.replace(/[^0-9Xx]/g, '')}.json`] : []), ...[...new Set(keys)].slice(0, 12).map((k) => `/books/${k}.json`)];
    type Edition = {
      key?: string;
      table_of_contents?: { title?: string; label?: string; pagenum?: string; level?: number }[];
      publish_date?: string;
      publishers?: string[];
      number_of_pages?: number;
    };
    let best: { chapters: { title: string; startPage?: number }[]; edition?: string; url?: string } = { chapters: [] };
    for (let i = 0; i < editionPaths.length && best.chapters.length < 3; i += 4) {
      const batch = await Promise.all(editionPaths.slice(i, i + 4).map((p) => this.olJson<Edition>(p).catch(() => null)));
      for (const ed of batch) {
        const toc = (ed?.table_of_contents ?? [])
          .filter((t) => (t.level ?? 0) <= 2)
          .map((t) => {
            const title = [t.label, t.title].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
            const page = Number.parseInt(String(t.pagenum ?? '').replace(/^p\.?\s*/i, ''), 10);
            return { title: title.slice(0, 200), startPage: Number.isInteger(page) && page > 0 ? page : undefined };
          })
          .filter((t) => t.title && !/^(cover|title page|copyright|contents|table of contents|notes|endnotes|acknowledge?ments|image credits|illustration credits|credits|index|bibliography|references|further reading|about the author|also by .*)$/i.test(t.title));
        if (toc.length > best.chapters.length) {
          const pub = [ed?.publishers?.[0], ed?.publish_date].filter(Boolean).join(', ');
          best = { chapters: toc, edition: pub ? `the ${pub} edition` : undefined, url: ed?.key ? `https://openlibrary.org${ed.key}` : undefined };
        }
      }
    }
    if (best.url) sources.push({ title: 'Open Library edition (contents)', url: best.url });
    return { chapters: best.chapters.length >= 3 ? best.chapters : [], edition: best.edition, description, sources };
  }

  /** Wikipedia's summary of the book, only if the article mentions the author (avoids wrong pages). */
  private async wikipedia(book: { title: string; authors: string[] }) {
    const q = new URLSearchParams({ action: 'query', list: 'search', srsearch: `${book.title} ${book.authors[0] ?? ''} book`, srlimit: '1', format: 'json' });
    const res = await fetch(`https://en.wikipedia.org/w/api.php?${q}`, { headers: OL_HEADERS, signal: AbortSignal.timeout(8_000) });
    const hit = ((await res.json()) as { query?: { search?: { title: string }[] } }).query?.search?.[0];
    if (!hit) return null;
    const sum = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(hit.title.replace(/ /g, '_'))}`, {
      headers: OL_HEADERS,
      signal: AbortSignal.timeout(8_000),
    });
    const data = (await sum.json()) as { extract?: string; content_urls?: { desktop?: { page?: string } } };
    const surname = book.authors[0]?.split(' ').pop()?.toLowerCase();
    // The article must be about the book: its title shares the book's first word, and it mentions the author.
    const firstWord = book.title.toLowerCase().replace(/^(the|a|an)\s+/, '').split(/[\s:,]+/)[0];
    if (!data.extract || !hit.title.toLowerCase().includes(firstWord)) return null;
    if (hit.title.toLowerCase().includes(surname ?? '\u0000') && !hit.title.toLowerCase().includes(firstWord)) return null;
    if (surname && !data.extract.toLowerCase().includes(surname)) return null;
    return { text: data.extract.slice(0, 2500), source: { title: `Wikipedia: ${hit.title}`, url: data.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.title)}` } };
  }

  /** Gemini with Google Search grounding (needs a key/tier that includes it). */
  private async searchContents(book: { title: string; authors: string[]; isbn?: string; publisher?: string; publishedDate?: string; pageCount?: number }) {
    const prompt = [
      `Book: "${book.title}"${book.authors.length ? ` by ${book.authors.join(', ')}` : ''}`,
      book.isbn ? `ISBN: ${book.isbn}` : null,
      book.publisher ? `Publisher: ${book.publisher}` : null,
      book.publishedDate ? `Published: ${book.publishedDate}` : null,
      book.pageCount ? `Page count (from metadata): ${book.pageCount}` : null,
      'Find its table of contents and a short description.',
    ]
      .filter(Boolean)
      .join('\n');
    const { data, sources } = await this.ai.json<AiAnswer>({ system: SEARCH_SYSTEM, prompt, search: true, maxOutputTokens: 4096 });
    // Without sources, a "found" contents list can't be trusted.
    const chapters =
      data.found && sources.length
        ? (Array.isArray(data.chapters) ? data.chapters : [])
            .map((c) => ({
              title: typeof c.title === 'string' ? c.title.trim().slice(0, 200) : '',
              startPage: data.pageNumbersSource && typeof c.startPage === 'number' && Number.isInteger(c.startPage) && c.startPage > 0 ? c.startPage : undefined,
            }))
            .filter((c) => c.title)
        : [];
    return { chapters, edition: data.edition?.trim() || undefined, description: data.description?.trim(), sources };
  }

  private async googleBooks(title: string, author?: string, isbn?: string): Promise<BookCandidate[]> {
    const q = isbn ? `isbn:${isbn.replace(/[^0-9Xx]/g, '')}` : [`intitle:${title}`, author ? `inauthor:${author}` : ''].filter(Boolean).join(' ');
    const url = this.googleUrl('volumes', { q, maxResults: '5', printType: 'books' });
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { items?: { volumeInfo?: Record<string, any> }[] };
    return (data.items ?? [])
      .map((it) => it.volumeInfo ?? {})
      .filter((v) => v.title)
      .slice(0, 3)
      .map((v) => {
        const ids = (v.industryIdentifiers ?? []) as { type: string; identifier: string }[];
        const img = v.imageLinks?.thumbnail ?? v.imageLinks?.smallThumbnail;
        return {
          source: 'Google Books' as const,
          title: [v.title, v.subtitle].filter(Boolean).join(': '),
          authors: v.authors ?? [],
          pageCount: v.pageCount || undefined,
          categories: v.categories ?? [],
          language: v.language ? (LANG[v.language] ?? v.language) : undefined,
          description: typeof v.description === 'string' ? stripHtml(v.description).slice(0, 5000) : undefined,
          isbn: ids.find((i) => i.type === 'ISBN_13')?.identifier ?? ids.find((i) => i.type === 'ISBN_10')?.identifier,
          cover: img ? String(img).replace(/^http:/, 'https:').replace('&edge=curl', '') : undefined,
          publisher: v.publisher,
          publishedDate: v.publishedDate,
        };
      });
  }

  private async openLibrary(title: string, author?: string, isbn?: string): Promise<BookCandidate[]> {
    const params = new URLSearchParams({ limit: '3', fields: 'title,author_name,number_of_pages_median,isbn,cover_i,subject,publisher,first_publish_year' });
    if (isbn) params.set('isbn', isbn);
    else {
      params.set('title', title);
      if (author) params.set('author', author);
    }
    const res = await fetch(`https://openlibrary.org/search.json?${params}`, {
      headers: { 'user-agent': 'Bindgram/0.1 (personal reading companion)' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { docs?: Record<string, any>[] };
    return (data.docs ?? []).slice(0, 3).map((d) => ({
      source: 'Open Library' as const,
      title: d.title,
      authors: d.author_name ?? [],
      pageCount: d.number_of_pages_median || undefined,
      categories: (d.subject ?? []).slice(0, 3),
      // Open Library lists every edition's language, so the first one isn't meaningful: leave it out.
      isbn: (d.isbn ?? []).find((i: string) => i.length === 13) ?? d.isbn?.[0],
      cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : undefined,
      publisher: d.publisher?.[0],
      publishedDate: d.first_publish_year ? String(d.first_publish_year) : undefined,
    }));
  }
}

function dedupe(sources: Source[]): Source[] {
  const seen = new Set<string>();
  return sources.filter((s) => (seen.has(s.url) ? false : (seen.add(s.url), true)));
}

export function stripHtml(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
