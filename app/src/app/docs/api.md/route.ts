// The whole AI API as one Markdown page, for agents (linked from /llms.txt).
import { apiMd, originOf } from '@/lib/agent-docs';

export function GET(req: Request): Response {
  return new Response(apiMd(originOf(req)), { headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'public, max-age=300' } });
}
