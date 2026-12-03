import globals from "globals";
export default [
  { ignores: ["dist/**", "node_modules/**", "supabase/**"] },
  { files: ["src/**/*.js", "test/**/*.js", "vite.config.js"],
    languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: { ...globals.browser, ...globals.node, __BUILD__: "readonly" } },
    rules: { "no-undef": "error", "no-unused-vars": ["warn", { args: "none", caughtErrors: "none" }] } }
];
