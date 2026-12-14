(function (root) {
  "use strict";
  // Sandbox-only TTS endpoint for this independent demo.
  // The anon/publishable key is a public client key, not OPENAI_API_KEY.
  root.SupportDemoTts = {
    projectRef: "aqdjbssfczsmruntinne",
    url: "https://aqdjbssfczsmruntinne.supabase.co/functions/v1/support-tts",
    ragUrl: "https://aqdjbssfczsmruntinne.supabase.co/functions/v1/support-rag",
    anonKey: ""
  };
})(typeof window !== "undefined" ? window : globalThis);
