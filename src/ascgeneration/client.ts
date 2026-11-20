import { extractDbiAccessorRes, extractOnlineHtmlBootstrap, normalizeDbiTables } from './parser.ts';
import type { AscClientConfig, AscFetchResult } from './types.ts';

/**
 * AscClient automates bootstrap & RPC timetable retrieval against an EduPage / aSc TimeTables Online instance.
 */
export class AscClient {
  private readonly baseUrl: string;
  private ttgpid?: string;
  private ttNum?: string;
  private cookie?: string;
  private gsh?: string;
  private readonly userAgent: string;

  constructor(config: AscClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.ttgpid = config.ttgpid;
    this.ttNum = config.ttNum;
    this.cookie = config.cookie;
    this.gsh = config.gsh;
    this.userAgent =
      config.userAgent ??
      'Mozilla/5.0 (compatible; ascgeneration/1.0; +https://edupage.org)';
  }

  private buildHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent': this.userAgent,
      Accept: 'application/json, text/html, */*',
      ...extra,
    };
    if (this.cookie) {
      headers['Cookie'] = this.cookie;
    }
    return headers;
  }

  async bootstrapFromOnlinePhp(): Promise<AscFetchResult> {
    const query = this.ttgpid ? `?ttgpid=${encodeURIComponent(this.ttgpid)}` : '';
    const endpoint = `${this.baseUrl}/timetable/online.php${query}`;

    try {
      const response = await fetch(endpoint, {
        method: 'GET',
        headers: this.buildHeaders(),
      });

      const html = await response.text();
      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          stage: 'bootstrap',
          endpoint,
          rawHtmlSnippet: html.slice(0, 600),
          error: `HTTP ${response.status} from ${endpoint}`,
        };
      }

      const bootstrap = extractOnlineHtmlBootstrap(html);
      if (bootstrap.gsh) this.gsh = bootstrap.gsh;
      if (bootstrap.ttNum) this.ttNum = bootstrap.ttNum;
      if (bootstrap.ttgpid) this.ttgpid = bootstrap.ttgpid;

      if (bootstrap.embeddedDbi) {
        const timetable = normalizeDbiTables(bootstrap.embeddedDbi, {
          sourceFormat: 'online-html',
          sourceLabel: `Live Bootstrap (${this.baseUrl})`,
          ttgpid: this.ttgpid,
          ttNum: this.ttNum,
          gsh: this.gsh,
          schoolName: bootstrap.schoolName,
        });
        return {
          ok: true,
          status: response.status,
          stage: 'bootstrap',
          endpoint,
          gsh: this.gsh,
          ttNum: this.ttNum,
          ttgpid: this.ttgpid,
          timetable,
        };
      }

      return {
        ok: true,
        status: response.status,
        stage: 'bootstrap',
        endpoint,
        gsh: this.gsh,
        ttNum: this.ttNum,
        ttgpid: this.ttgpid,
        rawHtmlSnippet: html.slice(0, 600),
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        stage: 'bootstrap',
        endpoint,
        error: `Network request failed: ${(err as Error).message}`,
      };
    }
  }

  async fetchRegularTimetable(ttNumOverride?: string): Promise<AscFetchResult> {
    const targetTtNum = ttNumOverride ?? this.ttNum ?? this.ttgpid ?? '';
    const endpoint = `${this.baseUrl}/timetable/server/regulartt.js?__func=regularttGetData`;

    const payload = {
      __args: [null, targetTtNum],
      __gsh: this.gsh ?? '00000000',
    };

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: this.buildHeaders({
          'Content-Type': 'application/json; charset=UTF-8',
          Referer: `${this.baseUrl}/timetable/online.php${this.ttgpid ? `?ttgpid=${this.ttgpid}` : ''}`,
        }),
        body: JSON.stringify(payload),
      });

      const rawText = await response.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return {
          ok: false,
          status: response.status,
          stage: 'rpc-regulartt',
          endpoint,
          rawHtmlSnippet: rawText.slice(0, 600),
          error: `Non-JSON response (HTTP ${response.status}). Session cookie or gsh may be invalid or expired.`,
        };
      }

      const dbi = extractDbiAccessorRes(parsed);
      if (!dbi) {
        return {
          ok: false,
          status: response.status,
          stage: 'rpc-regulartt',
          endpoint,
          rawPayload: parsed,
          error: 'RPC responded with JSON, but dbiAccessorRes.tables was missing.',
        };
      }

      const timetable = normalizeDbiTables(dbi, {
        sourceFormat: 'rpc-envelope',
        sourceLabel: `Live RPC (${this.baseUrl})`,
        ttgpid: this.ttgpid,
        ttNum: targetTtNum,
        gsh: this.gsh,
      });

      return {
        ok: true,
        status: response.status,
        stage: 'rpc-regulartt',
        endpoint,
        gsh: this.gsh,
        ttNum: targetTtNum,
        ttgpid: this.ttgpid,
        rawPayload: parsed,
        timetable,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        stage: 'rpc-regulartt',
        endpoint,
        error: `RPC network error: ${(err as Error).message}`,
      };
    }
  }

  async fetchAll(): Promise<AscFetchResult> {
    const boot = await this.bootstrapFromOnlinePhp();
    if (boot.timetable) {
      return boot;
    }
    if (!boot.ok && !this.gsh && !this.ttNum) {
      return boot;
    }
    return this.fetchRegularTimetable();
  }
}
