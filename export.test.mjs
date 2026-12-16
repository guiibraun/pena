// The export dialog's file plan and its .zip (the DOM part is exercised in the app).
import { expect, mock, test } from 'bun:test';
mock.module('./public/ui.js', () => ({ h() {}, ic() {}, menu() {} }));
mock.module('./public/i18n.js', () => ({ t: (s) => s }));
const { planFiles, zip } = await import('./public/export.js');

test('one file per screen, one for PDF and .fig, names never repeat', () => {
  const screens = [{ id: 'a', name: 'Início' }, { id: 'b', name: 'Início' }, { id: 'c', name: 'a/b' }, { id: 'd', name: 'fora' }];
  const outputs = [{ format: 'png' }, { format: 'svg', ids: new Set(['c']) }, { format: 'pdf' }, { format: 'fig', ids: new Set(['a']) }];
  const files = planFiles(outputs, screens, new Set(['a', 'b', 'c']), 'doc');
  expect(files.map((f) => f.name)).toEqual(['Início.png', 'Início 2.png', 'a-b.png', 'a-b.svg', 'doc.pdf', 'Início.fig']);
  expect(planFiles(outputs, screens, new Set(), 'doc')).toEqual([]);
});

test('the .zip lists every file, stored, with UTF-8 names', async () => {
  const bytes = Buffer.from(await (await zip([{ name: 'Cardápio.txt', blob: new Blob(['olá']) }, { name: 'b.txt', blob: new Blob(['123456789']) }])).arrayBuffer());
  const end = bytes.length - 22;
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50);
  expect(bytes.readUInt16LE(end + 10)).toBe(2);
  let at = bytes.readUInt32LE(end + 16);
  expect(bytes.readUInt32LE(at)).toBe(0x02014b50);
  expect(bytes.readUInt16LE(at + 8) & 0x800).toBe(0x800);
  at += 46 + bytes.readUInt16LE(at + 28);
  expect(bytes.readUInt32LE(at + 16)).toBe(0xcbf43926); // CRC-32 of "123456789"
});
