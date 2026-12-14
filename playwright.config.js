// E2E do painel contra o servidor de QA (dados fictícios, sem Supabase). Rodar: npm run test:e2e
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 1, // o servidor de QA guarda o estado na memória
  use: { baseURL: 'http://localhost:3299', channel: 'chrome', viewport: { width: 1280, height: 800 } },
  webServer: {
    command: 'node docker/server.js',
    env: { QA_MOCK: '1', PORT: '3299' },
    url: 'http://localhost:3299',
    reuseExistingServer: false
  }
});
