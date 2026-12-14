(function (root) {
  "use strict";
  // Production TTS/RAG endpoints for this independent demo.
  // The anon/publishable key is a public client key, not OPENAI_API_KEY.
  root.SupportDemoTts = {
    projectRef: "umtqpstacjdwxcvcirbl",
    url: "https://umtqpstacjdwxcvcirbl.supabase.co/functions/v1/support-tts",
    ragUrl: "https://umtqpstacjdwxcvcirbl.supabase.co/functions/v1/support-rag",
    anonKey: "sb_publishable_PtWhyYhKGUVxph4o80oGbg_aeZVnUyk"
  };
})(typeof window !== "undefined" ? window : globalThis);
