export default {
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/health") return new Response("ok", { headers: { "Cache-Control": "no-store" } });
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler;
