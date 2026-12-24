import { expect, it } from 'vitest';
import { readPage } from './wclPage';

const answer = (report: unknown) => JSON.stringify({ data: { reportData: { report } } });

it('uma resposta sem a lista de eventos é erro, e uma página vazia não', () => {
  for (const report of [null, {}, { events: null }]) expect(readPage(answer(report))).toEqual({ errors: [expect.any(String)] });
  expect(readPage(answer({ events: { data: [], nextPageTimestamp: null } }))).toEqual({ next: null, data: [] });
});

it('os erros da API passam como vieram, e a próxima página também', () => {
  expect(readPage(JSON.stringify({ errors: [{ message: 'limite' }] }))).toEqual({ errors: ['limite'] });
  expect(readPage(answer({ events: { data: [{ timestamp: 1 }], nextPageTimestamp: 7 } }))).toEqual({ next: 7, data: [{ timestamp: 1 }] });
});
