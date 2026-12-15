// The API an AI uses, as OpenAPI 3.1 (lib/openapi.ts), for code generators and agent frameworks.
import { originOf } from '@/lib/agent-docs';
import { openApi } from '@/lib/openapi';

export function GET(req: Request): Response {
  return Response.json(openApi(originOf(req)), { headers: { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' } });
}
