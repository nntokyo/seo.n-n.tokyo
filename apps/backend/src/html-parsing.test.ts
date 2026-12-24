import assert from 'node:assert/strict';
import test from 'node:test';
import * as cheerio from 'cheerio';
import { analyzeHtml } from './analyzer.js';

test('reads the page fields through cheerio', () => {
  const result = analyzeHtml(
    'https://example.com/',
    `<!doctype html><html lang="ja"><head><title>Example</title>
      <meta name="description" content="About"><link rel="canonical" href="https://example.com/"></head>
      <body><h1>Hello <b>world</b></h1><h2>Next</h2><p>Text</p>
      <img src="/a.png"><a href="/x">Link <i>one</i></a></body></html>`,
    100,
    200,
  );
  const json = JSON.stringify(result);
  for (const value of ['Example', 'About', 'Hello world', 'Link one']) assert.ok(json.includes(value), value);
});

test('supports the selector kinds used by the analyzers', () => {
  const $ = cheerio.load(
    '<h2>A</h2><p>after</p><ul><li>1</li><li>2</li></ul><link rel="preload stylesheet" href="/s.css"><a target="_blank" href="/a">x</a>',
  );
  assert.equal($('h2').next('p').text(), 'after');
  assert.equal($('ul > li').length, 2);
  assert.equal($('ul').find('li').first().text(), '1');
  assert.equal($('link[rel~="stylesheet"][href]').attr('href'), '/s.css');
  assert.equal($('a[target="_blank"], h2').length, 2);

  const xml = cheerio.load(
    '<urlset><url><loc>https://example.com/</loc><xhtml:link rel="alternate" hreflang="ja" href="https://example.com/ja"/></url></urlset>',
    { xmlMode: true },
  );
  assert.equal(xml('urlset > url').find('loc').text(), 'https://example.com/');
  assert.equal(xml('url').find('xhtml\\:link, link').attr('hreflang'), 'ja');
});
