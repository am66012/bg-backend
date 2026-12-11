import { BadGatewayException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface GenerateOptions {
  system: string;
  prompt: string;
  temperature?: number;
  maxOutputTokens?: number;
  /** Ask for JSON output (structured tasks). Not combinable with `search`. */
  json?: boolean;
  /** OpenAPI-style schema for JSON output. */
  schema?: Record<string, unknown>;
  /** Ground the answer in Google Search results (sources are returned). */
  search?: boolean;
  /** Background jobs: longer timeouts and more, spaced-out retries (nobody is waiting on the request). */
  patient?: boolean;
}

export interface Source {
  title: string;
  url: string;
}

export interface GenerateResult {
  text: string;
  sources: Source[];
}

interface GeminiResponse {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
    groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string } }[] };
  }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
  error?: { message?: string };
}

/**
 * Server-side Google Gemini client (free tier: https://aistudio.google.com/apikey).
 * The key never reaches the browser. Without GEMINI_API_KEY every AI feature is off and the rest
 * of Bindgram works as normal.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly apiKey?: string;
  readonly model: string;
  /** Tried in order when the main model is overloaded (Gemini's free tier often returns 503). */
  private readonly fallbacks: string[];

  constructor(config: ConfigService) {
    this.apiKey = config.get<string>('GEMINI_API_KEY') || undefined;
    this.model = config.get<string>('GEMINI_MODEL', 'gemini-3.5-flash-lite');
    this.fallbacks = config
      .get<string>('GEMINI_FALLBACK_MODELS', 'gemini-flash-lite-latest,gemini-3.5-flash')
      .split(',')
      .map((m) => m.trim())
      .filter((m) => m && m !== this.model);
    if (!this.apiKey) this.logger.warn('GEMINI_API_KEY is not set — AI features are disabled');
  }

  get enabled(): boolean {
    return Boolean(this.apiKey);
  }

  async generate(opts: GenerateOptions): Promise<string> {
    return (await this.run(opts)).text;
  }

  /**
   * Text plus the web sources Gemini used (when `search` is on). Overloads (503/500) and timeouts are
   * retried once, then the fallback models are tried, so a busy moment doesn't fail the request.
   */
  async run(opts: GenerateOptions): Promise<GenerateResult> {
    if (!this.apiKey) throw new ServiceUnavailableException('AI is not configured');
    const plan = opts.patient
      ? [this.model, this.model, ...this.fallbacks, this.model, ...this.fallbacks.slice(0, 1), this.model]
      : [this.model, this.model, ...this.fallbacks];
    const waits = opts.patient ? [2000, 4000, 4000, 8000, 10000, 15000, 20000] : [1500, 500, 500];
    let lastErr: unknown;
    for (let i = 0; i < plan.length; i++) {
      try {
        return await this.attempt(plan[i], opts);
      } catch (err) {
        lastErr = err;
        if (!(err instanceof TransientAiError)) throw err;
        if (i < plan.length - 1) await new Promise((r) => setTimeout(r, waits[Math.min(i, waits.length - 1)]));
      }
    }
    this.logger.warn(`Gemini unavailable after ${plan.length} attempts: ${(lastErr as Error).message}`);
    throw new ServiceUnavailableException('The AI is busy right now. Try again in a minute.');
  }

  private async attempt(model: string, opts: GenerateOptions): Promise<GenerateResult> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const generationConfig: Record<string, unknown> = {
      temperature: opts.temperature ?? 0.4,
      maxOutputTokens: opts.maxOutputTokens ?? 2048,
    };
    if (opts.json && !opts.search) {
      generationConfig.responseMimeType = 'application/json';
      if (opts.schema) generationConfig.responseSchema = opts.schema;
    }

    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey as string },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: opts.system }] },
          contents: [{ role: 'user', parts: [{ text: opts.prompt }] }],
          generationConfig,
          ...(opts.search ? { tools: [{ google_search: {} }] } : {}),
        }),
        signal: AbortSignal.timeout(opts.search ? 45_000 : opts.patient ? 60_000 : 30_000),
      });
    } catch (err) {
      this.logger.warn(`Gemini ${model} request failed: ${(err as Error).message}`);
      throw new TransientAiError((err as Error).message);
    }

    const data = (await res.json().catch(() => ({}))) as GeminiResponse;
    if (!res.ok) {
      this.logger.warn(`Gemini ${model} ${res.status}: ${data.error?.message ?? 'unknown error'}`);
      if (res.status === 503 || res.status === 500 || res.status === 504) throw new TransientAiError(`HTTP ${res.status}`);
      if (res.status === 429) throw new ServiceUnavailableException('The free AI quota is used up for now. Try again later.');
      throw new BadGatewayException('The AI service returned an error.');
    }

    const u = data.usageMetadata;
    if (u) this.logger.log(`Gemini ${model}${opts.search ? ' +search' : ''}: ${u.promptTokenCount ?? 0} in / ${u.candidatesTokenCount ?? 0} out tokens`);

    const cand = data.candidates?.[0];
    const text = cand?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? '').join('') ?? '';
    if (!text.trim()) throw new BadGatewayException('The AI service returned an empty answer.');

    const seen = new Set<string>();
    const sources: Source[] = [];
    for (const c of cand?.groundingMetadata?.groundingChunks ?? []) {
      const uri = c.web?.uri;
      if (uri && !seen.has(uri)) {
        seen.add(uri);
        sources.push({ title: c.web?.title ?? new URL(uri).hostname, url: uri });
      }
    }
    return { text: text.trim(), sources };
  }

  /** Runs a JSON task and parses the answer (tolerates ```json fences when search is on). */
  async json<T>(opts: GenerateOptions): Promise<{ data: T; sources: Source[] }> {
    const { text, sources } = await this.run({ ...opts, json: true, temperature: opts.temperature ?? 0.2 });
    const parsed = parseJson<T>(text);
    if (parsed === null) {
      this.logger.warn(`Unparseable AI JSON: ${text.slice(0, 200)}`);
      throw new BadGatewayException('The AI answer was malformed. Try again.');
    }
    return { data: parsed, sources };
  }
}

/** Overload or timeout: worth retrying, possibly on another model. */
class TransientAiError extends Error {}

export function parseJson<T>(text: string): T | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
  const candidates = [fenced, text, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)];
  for (const c of candidates) {
    if (!c?.trim()) continue;
    try {
      return JSON.parse(c) as T;
    } catch {
      /* try the next shape */
    }
  }
  return null;
}
