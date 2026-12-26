import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';

// Run after building. No live services, sockets, credentials or shared world.
const site = await preview({configFile:false, preview:{host:'127.0.0.1',port:0}});
const origin = 'http://127.0.0.1:' + site.httpServer.address().port;
const browser = await chromium.launch({
  executablePath:process.env.CHROMIUM_PATH, args:['--enable-unsafe-swiftshader','--use-angle=swiftshader'],
});
try {
  const context = await browser.newContext({viewport:{width:1524,height:800}});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror',error => errors.push(error.message));
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/empty') return route.fulfill({contentType:'text/html',body:'<!doctype html>'});
    if (url.pathname === '/tellus-config.json') return route.fulfill({
      json:{worldApiBase:'',worldId:'local',worldTemplate:'tellus',enabledAgents:[]},
    });
    if (url.pathname.startsWith('/api/')) return route.fulfill({status:404,json:{}});
    return route.continue();
  });
  await context.routeWebSocket('**/*',socket => socket.close());
  await page.addInitScript(() => {
    localStorage.setItem('tellus.classicAvatar','1');
    localStorage.setItem('tellus.onboarding.seen.v1','1');
  });
  await page.goto(origin,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => !!window.tellusAgent?.sayChat);
  await page.evaluate(() => {
    const agent = window.tellusAgent;
    for(let i = 0; i < 130; i++) agent.sayChat('The garden is near the fountain. '.repeat(5) + i);
    agent.sayChat('sample'.repeat(92));
    agent.sayChat('Nearby only', {channel:'nearby'});
    agent.sayChat('Private only', {channel:'dm',recipientId:'fixture-guest'});
  });
  const panel = page.locator('.world-mini-chat');
  const log = panel.getByRole('log');
  const input = panel.locator('.mini-chat-input');
  const tabs = panel.getByRole('navigation');
  const tab = name => tabs.getByRole('button',{name,exact:true}).click();
  await page.getByRole('button',{name:'Messages',exact:true}).first().click();
  await input.waitFor();
  assert.equal(await log.locator('article').count(),24);
  assert.doesNotMatch(await log.innerText(),/Private only|Nearby only/);
  for (const [width,height] of [[1524,800],[900,620],[375,684],[320,552],[812,375]]) {
    await page.setViewportSize({width,height});
    const layout = await panel.evaluate(p => {
      const find = sel => p.querySelector(sel);
      const text = find('textarea').getBoundingClientRect();
      const actions = find('.mini-chat-actions').getBoundingClientRect();
      const log = find('[role=log]');
      const hit = document.elementFromPoint(text.x + 18,text.y + 13);
      return {accessible:hit === find('textarea'), wrapped:log.scrollWidth <= log.clientWidth + 1,
        buttons:[...p.querySelectorAll('.mini-chat-actions button')].every(button => {
          const b = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(b.x + b.width/2, b.bottom - 4));
        }),
        separated:actions.top >= text.bottom && log.getBoundingClientRect().bottom <= text.top,
        visible:actions.bottom <= window.innerHeight && actions.bottom <= p.getBoundingClientRect().bottom};
    });
    console.log(width,layout);
    assert.ok(Object.values(layout).every(Boolean));
    await input.click({position:{x:18,y:13}});
    await page.keyboard.type('World ' + width);
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('hello');
    assert.equal(await input.inputValue(),'World ' + width + '\nhello');
    if (process.env.CAPTURE_CHAT) await page.screenshot({path:'chat-'+width+'.png'});
    if (width === 375) await panel.getByRole('button',{name:'Send',exact:true}).click();
    else await page.keyboard.press('Enter');
    await log.getByText('World ' + width + ' hello',{exact:true}).waitFor();
    assert.equal(await input.inputValue(),'');
    await input.fill('discard on tab change');
    await tab('Nearby');
    assert.equal(await input.inputValue(),'');
    assert.match(await log.innerText(),/Nearby only/);
    await input.fill('Nearby ' + width);
    await page.keyboard.press('Enter');
    await log.getByText('Nearby ' + width,{exact:true}).waitFor();
    await tab('DMs');
    assert.ok(await input.isDisabled());
    await tab('World');
    assert.doesNotMatch(await log.innerText(),/Private only|Nearby|discard on tab change/);
  }
  const other = await context.newPage();
  await other.goto(origin+'/empty');
  await input.fill('Draft from the previous visit');
  const reloaded = page.waitForEvent('domcontentloaded');
  await other.evaluate(() => {
    localStorage.setItem('tellus.account',JSON.stringify({accountId:'demo',label:'Example'}));
    localStorage.setItem('tellus.session','tlu1.demo.1.4102444800.synthetic');
  });
  await reloaded;
  await page.waitForFunction(() => !!window.tellusAgent?.sayChat);
  assert.equal(await panel.count(),0);
  await page.getByRole('button',{name:'Messages',exact:true}).first().click();
  assert.equal(await input.inputValue(),'');
  assert.doesNotMatch(await log.innerText(),/Private only|Draft from/);
  await other.close();
  assert.deepEqual(errors,[]);
  console.log('Passed chat layout, typing, button and keyboard send, audience and draft isolation.');
} finally {
  await browser.close();
  await site.close();
}
