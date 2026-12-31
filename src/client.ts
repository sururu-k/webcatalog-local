// classic-webcatalog.circle.ms へのHTTPクライアント
// .ASPXAUTH クッキー認証。全データをローカルに保存するため
// 新API(webcatalog-api)の180秒トライアル制限は関係しない。

import type { Config } from "./config.js";

const BASE = "https://classic-webcatalog.circle.ms";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export class WcClient {
  constructor(private cfg: Config) {}

  private headers(extra: Record<string, string> = {}) {
    return {
      "User-Agent": UA,
      Cookie: `.ASPXAUTH=${this.cfg.aspxauth}`,
      "X-Requested-With": "XMLHttpRequest",
      ...extra,
    };
  }

  async getText(path: string): Promise<string> {
    const res = await fetch(BASE + path, { headers: this.headers() });
    if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`);
    return res.text();
  }

  async getJson<T = any>(path: string, method: "GET" | "POST" = "GET"): Promise<T> {
    const res = await fetch(BASE + path, {
      method,
      headers: this.headers(method === "POST" ? { "Content-Length": "0" } : {}),
    });
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}`);
    return res.json() as Promise<T>;
  }

  /** サークル一覧ページ(HTML) → TheModel埋め込みJSON */
  async listPage(day: number, page: number): Promise<{ Circles: any[]; Sas: string }> {
    const html = await this.getText(`/Circle/List?day=${day}&page=${page}`);
    const m = html.match(/<script type="application\/json" id="TheModel">([\s\S]*?)<\/script>/);
    if (!m) throw new Error(`day${day} page${page}: TheModel not found (session expired?)`);
    return JSON.parse(m[1]);
  }

  /** サークル詳細JSON */
  circleDetail(webId: number): Promise<any> {
    return this.getJson(`/Circle/${webId}/DetailJson`, "POST");
  }

  /** スペース→{wid,circleId} 配置マッピング */
  getMapping2(day: string, hall: string): Promise<Record<string, { wid: number; id: number }>> {
    return this.getJson(`/Map/GetMapping2?day=${day}&hall=${hall}`);
  }

  /** mapcsv + minimapSettings */
  getMapDataFromExcel(hall: string): Promise<{ mapcsv: any[]; minimapSettings: any[] }> {
    return this.getJson(`/Map/GetMapDataFromExcel?hall=${hall}`);
  }

  getGenrePosition2(): Promise<any> {
    return this.getJson(`/Map/GetGenrePosition2`);
  }

  /** お気に入り一覧ページ(HTML) → TheModel */
  async favoritesPage(page: number): Promise<{ Circles: any[]; [k: string]: any }> {
    const html = await this.getText(`/User/Favorites?page=${page}`);
    const m = html.match(/<script type="application\/json" id="TheModel">([\s\S]*?)<\/script>/);
    if (!m) throw new Error(`favorites page${page}: TheModel not found`);
    return JSON.parse(m[1]);
  }

  /** 地図タイルのSASトークン(/Map ページから毎回取り直す) */
  async mapTileSas(): Promise<{ baseUrl: string; query: string }> {
    const html = await this.getText("/Map");
    const b = html.match(/TiledMapBase\.BaseUrl = '([^']+)'/);
    const q = html.match(/TiledMapBase\.Query = '([^']+)'/);
    if (!b || !q) throw new Error("tile SAS not found in /Map page");
    return { baseUrl: b[1], query: q[1].replace(/\\u0026/g, "&") };
  }

  async download(url: string, headers: Record<string, string> = { "User-Agent": UA }): Promise<Buffer> {
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`download ${url.split("?")[0]} -> ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  /** カット画像(要クッキー。未認証だと200でログインHTMLが返る) */
  downloadCut(path: string): Promise<Buffer> {
    return this.download(BASE + path, this.headers());
  }
}

export const IMAGE_EXTS = ["webp", "jpg", "png", "gif"] as const;

/** 先頭バイトから画像形式を判定(カットの Content-Type は octet-stream のため使えない) */
export function imageExt(buf: Buffer): (typeof IMAGE_EXTS)[number] | null {
  const head = buf.toString("latin1", 0, 12);
  if (head.startsWith("RIFF") && head.endsWith("WEBP")) return "webp";
  if (head.startsWith("\xff\xd8\xff")) return "jpg";
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "png";
  if (head.startsWith("GIF8")) return "gif";
  return null;
}

/** 簡易並列プール */
export async function pool<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let idx = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (idx < items.length) {
        const i = idx++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}
