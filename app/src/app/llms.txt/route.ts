// The short guide an AI agent reads first (the llms.txt convention: llmstxt.org).
import { llmsTxt, originOf } from '@/lib/agent-docs';

export function GET(req: Request): Response {
  return new Response(llmsTxt(originOf(req)), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' } });
}
