import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Source } from './ai.service';
import { BookLookupService, LANG, stripHtml } from './book-lookup.service';

/** One row in the search results. `id` is opaque to the client: "gb:<volumeId>" or "ol:<workId>:<editionId>". */
export interface SearchResult {
  id: string;
  source: 'Google Books' | 'Open Library';
  title: string;
  authors: string[];
  year?: string;
  cover?: string;
  pageCount?: number;
  editions?: number;
}

/** Everything Bindgram needs to add the book, so the reader types nothing. */
export interface BookDetails {
  source: SearchResult['source'];
  title: string;
  authors: string[];
  pageCount?: number;
  isbn?: string;
  cover?: string;
  publisher?: string;
  publishedDate?: string;
  language?: string;
  format?: 'print' | 'ebook';
  /** The publisher's / catalogue's description (not AI). */
  description?: string;
  /** AI-written from the gathered sources; used only when there's no catalogue description. */
  aiDescription?: string;
  category?: string;
  topics: string[];
  chapters: { title: string; startPage?: number }[];
  pageNumbers: boolean;
  edition?: string;
  ai: boolean;
  notes: string[];
  sources: Source[];
}

const OL = 'https://openlibrary.org';
const BACK_MATTER =
  /^(cover|title page|copyright|contents|table of contents|notes|endnotes|acknowledge?ments|image credits|illustration credits|credits|index|bibliography|references|further reading|about the author|also by .*)$/i;

type OlEdition = {
  key?: string;
  title?: string;
  languages?: { key: string }[];
  number_of_pages?: number;
  isbn_13?: string[];
  isbn_10?: string[];
  publishers?: string[];
  publish_date?: string;
  physical_format?: string;
  covers?: number[];
  table_of_contents?: { title?: string; label?: string; pagenum?: string; level?: number }[];
};

@Injectable()
export class BookSearchService {
  private readonly logger = new Logger(BookSearchService.name);

  constructor(private readonly lookup: BookLookupService) {}

  /** Searches Google Books and Open Library together; Google first (better matching), duplicates removed. */
  async search(q: string): Promise<SearchResult[]> {
    const query = q.trim();
    if (query.length < 2) return [];
    const isbn = asIsbn(query);
    const [google, ol] = await Promise.all([
      this.searchGoogle(isbn ? `isbn:${isbn}` : query).catch((e) => {
        this.logger.warn(`Google Books search failed: ${(e as Error).message}`);
        return [] as Hit[];
      }),
      this.searchOpenLibrary(isbn ? { isbn } : { q: query }).catch((e) => {
        this.logger.warn(`Open Library search failed: ${(e as Error).message}`);
        return [] as Hit[];
      }),
    ]);

    // Merge the same book found by both sources: keep Open Library's id (it has edition and contents
    // data) and fill gaps from Google. Being found by both is a good sign it's the real book.
    const byKey = new Map<string, Hit>();
    for (const h of [...ol, ...google]) {
      const k = bookKey(h);
      const prev = byKey.get(k);
      if (!prev) {
        byKey.set(k, { ...h });
        continue;
      }
      prev.both = prev.source !== h.source || prev.both;
      prev.cover ??= h.cover;
      prev.pageCount ??= h.pageCount;
      prev.editions ??= h.editions;
      prev.english ||= h.english;
      prev.position = Math.min(prev.position, h.position);
    }

    const companion = /\b(summary|summaries|workbook|journal|study guide|analysis|notebook|planner|key takeaways|cliff ?notes|in \d+ minutes)\b|\bby [a-z]+ [a-z]+$/i;
    const wantsCompanion = companion.test(query);
    const terms = words(query);
    const score = (h: Hit) => {
      if (isbn) return 10 - h.position + (h.source === 'Open Library' ? 1 : 0);
      const titleWords = new Set(words(h.title));
      const authorWords = new Set(h.authors.flatMap(words));
      const hit = terms.filter((t) => titleWords.has(t) || authorWords.has(t)).length / Math.max(1, terms.length);
      const mainTitle = norm(h.title.split(':')[0]);
      return (
        hit * 6 +
        (mainTitle === norm(query) || norm(query).startsWith(mainTitle) || mainTitle.startsWith(norm(query)) ? 2 : 0) +
        (h.both ? 3 : 0) +
        Math.min(3, Math.log2(h.editions ?? 1)) +
        (h.english ? 1 : h.english === false ? -3 : 0) +
        (h.cover ? 1 : 0) +
        (h.pageCount ? 0.5 : 0) +
        (h.authors.length ? 0.5 : -1) +
        (!wantsCompanion && companion.test(h.title) ? -6 : 0) -
        h.position * 0.15
      );
    };
    return [...byKey.values()]
      .map((h) => ({ h, s: score(h) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, 12)
      .map(({ h }) => ({
        id: h.id,
        source: h.source,
        title: h.title,
        authors: h.authors,
        year: h.year,
        cover: h.cover,
        pageCount: h.pageCount,
        editions: h.editions,
      }));
  }

  /** Full details for a picked result: facts, contents (from a source), and AI category/topics. */
  async details(id: string): Promise<BookDetails> {
    const [kind, a, b] = id.split(':');
    if (kind === 'gb' && a) return this.googleDetails(a);
    if (kind === 'ol' && /^OL\d+W$/.test(a ?? '')) return this.openLibraryDetails(a, /^OL\d+M$/.test(b ?? '') ? b : undefined);
    throw new BadRequestException('Unknown book id');
  }

  // ── Search

  private async searchGoogle(q: string): Promise<Hit[]> {
    const res = await fetch(this.lookup.googleUrl('volumes', { q, maxResults: '15', printType: 'books', orderBy: 'relevance' }), {
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { items?: { id: string; volumeInfo?: Record<string, any> }[] };
    return (data.items ?? [])
      .filter((it) => it.volumeInfo?.title)
      .map((it, position) => {
        const v = it.volumeInfo as Record<string, any>;
        const img = v.imageLinks?.thumbnail ?? v.imageLinks?.smallThumbnail;
        return {
          id: `gb:${it.id}`,
          source: 'Google Books' as const,
          title: [v.title, v.subtitle].filter(Boolean).join(': '),
          authors: v.authors ?? [],
          year: v.publishedDate?.slice(0, 4),
          cover: img ? String(img).replace(/^http:/, 'https:').replace('&edge=curl', '') : undefined,
          pageCount: v.pageCount || undefined,
          english: v.language ? v.language === 'en' : undefined,
          position,
        };
      });
  }

  private async searchOpenLibrary(by: { q?: string; isbn?: string }): Promise<Hit[]> {
    const params = new URLSearchParams({
      limit: '15',
      fields: 'key,title,subtitle,author_name,first_publish_year,cover_i,cover_edition_key,number_of_pages_median,edition_count,language',
    });
    if (by.isbn) params.set('isbn', by.isbn);
    else params.set('q', by.q ?? '');
    const data = await this.lookup.olJson<{ docs?: Record<string, any>[] }>(`/search.json?${params}`);
    return (data.docs ?? [])
      .filter((d) => d.title && d.key)
      .map((d, position) => ({
        id: `ol:${String(d.key).replace('/works/', '')}${d.cover_edition_key ? `:${d.cover_edition_key}` : ''}`,
        source: 'Open Library' as const,
        title: [d.title, d.subtitle].filter(Boolean).join(': '),
        authors: d.author_name ?? [],
        year: d.first_publish_year ? String(d.first_publish_year) : undefined,
        cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : undefined,
        pageCount: d.number_of_pages_median || undefined,
        editions: d.edition_count || undefined,
        // Open Library lists every edition's language; "English available" is what matters here.
        english: Array.isArray(d.language) ? d.language.includes('eng') : undefined,
        position,
      }));
  }

  // ── Details

  private async googleDetails(volumeId: string): Promise<BookDetails> {
    const res = await fetch(this.lookup.googleUrl(`volumes/${encodeURIComponent(volumeId)}`), { signal: AbortSignal.timeout(10_000) });
    if (res.status === 404) throw new NotFoundException('Book not found');
    if (!res.ok) throw new BadRequestException("Google Books didn't answer. Try another result or search again.");
    const v = ((await res.json()) as { volumeInfo?: Record<string, any> }).volumeInfo ?? {};
    const ids = (v.industryIdentifiers ?? []) as { type: string; identifier: string }[];
    const img = v.imageLinks?.large ?? v.imageLinks?.medium ?? v.imageLinks?.thumbnail ?? v.imageLinks?.smallThumbnail;
    const base = {
      title: [v.title, v.subtitle].filter(Boolean).join(': '),
      authors: (v.authors ?? []) as string[],
      pageCount: (v.printedPageCount || v.pageCount || undefined) as number | undefined,
      isbn: ids.find((i) => i.type === 'ISBN_13')?.identifier ?? ids.find((i) => i.type === 'ISBN_10')?.identifier,
      cover: img ? String(img).replace(/^http:/, 'https:').replace('&edge=curl', '') : undefined,
      publisher: v.publisher as string | undefined,
      publishedDate: v.publishedDate as string | undefined,
      language: v.language ? (LANG[v.language] ?? v.language) : undefined,
      description: typeof v.description === 'string' ? stripHtml(v.description).slice(0, 5000) : undefined,
    };
    // Contents: found by the lookup service in Open Library edition records (by ISBN, then title).
    const ctx = await this.lookup.context(base);
    return this.finish('Google Books', base, ctx, [{ title: 'Google Books', url: `https://books.google.com/books?id=${volumeId}` }], (v.categories ?? [])[0]);
  }

  private async openLibraryDetails(workId: string, editionHint?: string): Promise<BookDetails> {
    const [work, editions] = await Promise.all([
      this.lookup.olJson<{ title?: string; subtitle?: string; description?: string | { value?: string }; authors?: { author?: { key?: string } }[]; covers?: number[] }>(`/works/${workId}.json`),
      this.lookup.olJson<{ entries?: OlEdition[] }>(`/works/${workId}/editions.json?limit=100`).catch(() => ({ entries: [] as OlEdition[] })),
    ]);
    if (!work.title) throw new NotFoundException('Book not found');

    const authorKeys = (work.authors ?? []).map((a) => a.author?.key).filter((k): k is string => Boolean(k)).slice(0, 4);
    const authors = (await Promise.all(authorKeys.map((k) => this.lookup.olJson<{ name?: string }>(`${k}.json`).catch(() => null))))
      .map((a) => a?.name)
      .filter((n): n is string => Boolean(n));

    const list = editions.entries ?? [];
    const isEnglish = (e: OlEdition) => !e.languages?.length || e.languages.some((l) => l.key === '/languages/eng');
    const tocOf = (e: OlEdition) =>
      (e.table_of_contents ?? [])
        .filter((t) => (t.level ?? 0) <= 2)
        .map((t) => {
          const title = [t.label, t.title].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
          const page = Number.parseInt(String(t.pagenum ?? '').replace(/^p\.?\s*/i, ''), 10);
          return { title: title.slice(0, 200), startPage: Number.isInteger(page) && page > 0 ? page : undefined };
        })
        .filter((t) => t.title && !BACK_MATTER.test(t.title));

    // The edition the facts come from: the result's own edition if it's usable, else an English one with pages and an ISBN.
    // Typical length across English editions: odd editions (abridged, large print, box sets) score lower.
    const lengths = list.filter((e) => isEnglish(e) && e.number_of_pages).map((e) => e.number_of_pages as number).sort((x, y) => x - y);
    const median = lengths.length ? lengths[Math.floor(lengths.length / 2)] : undefined;
    const typical = (e: OlEdition) => (median && e.number_of_pages ? Math.abs(e.number_of_pages - median) / median <= 0.2 : false);
    const score = (e: OlEdition) =>
      (isEnglish(e) ? 4 : 0) +
      (e.languages?.some((l) => l.key === '/languages/eng') ? 1 : 0) +
      (e.number_of_pages ? 2 : 0) +
      (typical(e) ? 3 : 0) +
      (e.isbn_13?.length || e.isbn_10?.length ? 2 : 0) +
      (e.covers?.length ? 1 : 0) +
      (tocOf(e).length >= 3 ? 1 : 0) +
      (e.key === `/books/${editionHint}` ? 1 : 0) -
      (/audio|cd|cassette/i.test(e.physical_format ?? '') ? 6 : 0);
    const edition = [...list].sort((x, y) => score(y) - score(x))[0];

    // Contents: from the chosen edition if it has them, else the English edition with the longest list.
    const withToc = list.map((e) => ({ e, toc: tocOf(e) })).filter((x) => x.toc.length >= 3);
    const tocPick =
      (edition && withToc.find((x) => x.e.key === edition.key)) ??
      withToc.filter((x) => isEnglish(x.e)).sort((a, b) => b.toc.length - a.toc.length)[0] ??
      withToc.sort((a, b) => b.toc.length - a.toc.length)[0];

    const lang = edition?.languages?.[0]?.key.replace('/languages/', '');
    const cover = edition?.covers?.find((c) => c > 0) ?? work.covers?.find((c) => c > 0);
    const description = typeof work.description === 'string' ? work.description : work.description?.value;
    const base = {
      title: [work.title, work.subtitle].filter(Boolean).join(': '),
      authors,
      pageCount: edition?.number_of_pages,
      isbn: edition?.isbn_13?.[0] ?? edition?.isbn_10?.[0],
      cover: cover ? `https://covers.openlibrary.org/b/id/${cover}-L.jpg` : undefined,
      publisher: edition?.publishers?.[0],
      publishedDate: edition?.publish_date,
      language: lang ? (LANG[lang] ?? lang) : undefined,
      description: description ? stripHtml(description).replace(/\(\[source\]\[\d+\]\)|\[\d+\]: .*$/gms, '').trim().slice(0, 5000) : undefined,
      format: /ebook|electronic/i.test(edition?.physical_format ?? '') ? ('ebook' as const) : undefined,
    };
    const tocEdition = tocPick ? [tocPick.e.publishers?.[0], tocPick.e.publish_date].filter(Boolean).join(', ') : '';
    const sources: Source[] = [{ title: 'Open Library', url: `${OL}/works/${workId}` }];
    if (tocPick?.e.key) sources.push({ title: 'Open Library edition (contents)', url: `${OL}${tocPick.e.key}` });

    const ctx = await this.lookup.context(base, {
      known: { chapters: tocPick?.toc ?? [], edition: tocEdition ? `the ${tocEdition} edition` : undefined, sources: [] },
    });
    return this.finish('Open Library', base, ctx, sources);
  }

  private finish(
    source: BookDetails['source'],
    base: Omit<BookDetails, 'source' | 'topics' | 'chapters' | 'pageNumbers' | 'ai' | 'notes' | 'sources' | 'aiDescription' | 'category'>,
    ctx: Awaited<ReturnType<BookLookupService['context']>>,
    sources: Source[],
    catalogueCategory?: string,
  ): BookDetails {
    const notes = [...ctx.notes];
    if (base.pageCount) notes.unshift(`${base.pageCount} pages in this edition. If your copy differs, change it after adding.`);
    return {
      source,
      ...base,
      aiDescription: base.description ? undefined : ctx.description,
      category: ctx.category ?? catalogueCategory?.split('/')[0].trim(),
      topics: ctx.topics,
      chapters: ctx.chapters,
      pageNumbers: ctx.pageNumbers,
      edition: ctx.edition,
      ai: Boolean(ctx.description || ctx.category || ctx.topics.length),
      notes,
      sources: dedupe([...sources, ...ctx.sources]),
    };
  }
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'to', 'in', 'on', 'for', 'by']);
const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP.has(w));

/** Same book across sources and editions: main title (before ":") + author surname. */
const bookKey = (h: { title: string; authors: string[] }) =>
  `${norm(h.title.split(':')[0].replace(/\(.*?\)|\[.*?\]/g, ''))}|${norm(h.authors[0]?.split(' ').pop() ?? '')}`;

/** A 10- or 13-digit ISBN typed with or without dashes/spaces. */
function asIsbn(q: string): string | undefined {
  const d = q.replace(/[\s-]/g, '');
  return /^(97[89]\d{10}|\d{9}[\dXx])$/.test(d) ? d.toUpperCase() : undefined;
}

interface Hit extends SearchResult {
  english?: boolean;
  both?: boolean;
  position: number;
}

function dedupe(sources: Source[]): Source[] {
  const seen = new Set<string>();
  return sources.filter((s) => (seen.has(s.url) ? false : (seen.add(s.url), true)));
}
