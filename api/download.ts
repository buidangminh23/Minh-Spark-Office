import { countEvent, installerCounter, statsConfig, type StatsBindings } from './_shared/stats.js';

export async function GET(request: Request, bindings?: StatsBindings) {
  const url = new URL(request.url);
  const file = url.searchParams.get('file');
  const counter = installerCounter(file);
  if (!counter || !file) return new Response('Không tìm thấy bộ cài.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  await countEvent(statsConfig(bindings), request, counter, bindings);
  return new Response(null, { status: 302, headers: { Location: `/downloads/${file}`, 'Cache-Control': 'no-store' } });
}
