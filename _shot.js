const puppeteer = require('puppeteer');
(async () => {
  const browser = await puppeteer.launch({ headless: 'new' });
  const page = await browser.newPage();
  await page.setViewport({ width: 900, height: 600, deviceScaleFactor: 2 });
  await page.goto('file://' + process.env.CLAUDE_JOB_DIR + '/tmp/preview.html', { waitUntil: 'networkidle0' });
  await new Promise(r => setTimeout(r, 1200)); // let tailwind CDN apply
  await page.screenshot({ path: process.env.CLAUDE_JOB_DIR + '/tmp/preview.png' });
  await browser.close();
  console.log('shot done');
})().catch(e => { console.error(e); process.exit(1); });
