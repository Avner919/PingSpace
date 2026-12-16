import {defineConfig} from '@playwright/test';
const ci=process.env.CI==='true';
export default defineConfig({
 ...(ci?{workers:2,retries:1,forbidOnly:true}:{}),
 testDir:'./tests/e2e',fullyParallel:true,
 projects:[{name:'desktop',use:{viewport:{width:1365,height:1000}}},{name:'mobile',use:{viewport:{width:375,height:812}}}],
 reporter:'list',outputDir:'.artifacts/playwright-results',
 use:{baseURL:'http://127.0.0.1:5181',channel:process.env.PLAYWRIGHT_CHANNEL||'chrome',headless:true,trace:ci?'off':'retain-on-failure',video:'off',screenshot:'off'},
 webServer:{command:'node node_modules/vite/bin/vite.js --config tests/vite.config.mjs --host 127.0.0.1 --port 5181 --strictPort',url:'http://127.0.0.1:5181',reuseExistingServer:false,timeout:30000}
});
