import { allocateByBp, parseBRL, fmtBRL, fmtBp } from '../src/domain/money';
import { check, checkEq, finish } from './harness';

checkEq('allocateByBp 50/50 exato', allocateByBp(100_00, [{ id: 'a', bp: 5000 }, { id: 'b', bp: 5000 }]), [{ id: 'a', cents: 5000 }, { id: 'b', cents: 5000 }]);

const thirds = allocateByBp(100, [{ id: 'a', bp: 3333 }, { id: 'b', bp: 3333 }, { id: 'c', bp: 3334 }]);
checkEq('soma = 100 com pesos 3333/3333/3334', thirds.reduce((s, r) => s + r.cents, 0), 100);
check('maior resto recebe o centavo extra', thirds.find((r) => r.id === 'c')!.cents === 34);

let ok = true;
for (let i = 0; i < 1000; i++) {
  const total = Math.floor(Math.random() * 10_000_000) + 1;
  const n = 1 + Math.floor(Math.random() * 12);
  const weights = Array.from({ length: n }, (_, j) => ({ id: "d" + j, bp: 1 + Math.floor(Math.random() * 3000) }));
  const alloc = allocateByBp(total, weights);
  if (alloc.reduce((s, a) => s + a.cents, 0) !== total) { ok = false; break; }
  if (alloc.some((a) => a.cents < 0)) { ok = false; break; }
}
check('property-based: 1000 splits aleatorios sem perda/ganho de centavo', ok);

checkEq('parseBRL 1.234,56', parseBRL('1.234,56'), 123456);
checkEq('parseBRL R$ 10,00', parseBRL('R$ 10,00'), 1000);
checkEq('parseBRL vazio', parseBRL(''), 0);
checkEq('fmtBRL 123456', fmtBRL(123456), 'R$ 1.234,56');
checkEq('fmtBp 5000', fmtBp(5000), '50.00%');

const zero = allocateByBp(500, [{ id: 'a', bp: 0 }, { id: 'b', bp: 0 }]);
checkEq('peso total zero zera alocacoes', zero, [{ id: 'a', cents: 0 }, { id: 'b', cents: 0 }]);

finish('money');
