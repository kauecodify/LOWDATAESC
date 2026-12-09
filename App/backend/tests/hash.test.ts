import { sha256Hex, canonicalJson, chainHash, verifyChain, hashChain, GENESIS_HASH } from '../src/domain/hash';
import { check, checkEq, finish } from './harness';

checkEq('sha256 deterministico', sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

const items = [{ a: 1 }, { b: [2, 3] }, { c: 'x' }];
check('hashChain independe da ordem das chaves', hashChain([{ b: [2, 3], a: 1 }]) === hashChain([{ a: 1, b: [2, 3] }]));

const rec = (seq: number, prev: string, payload: unknown) => ({ sequence: seq, previousHash: prev, hash: chainHash(prev, payload), payload });
const chain = [rec(0, GENESIS_HASH, { op: 1 })];
chain.push(rec(1, chain[0].hash, { op: 2 }));
chain.push(rec(2, chain[1].hash, { op: 3 }));
check('cadeia valida de 3 registros', verifyChain(chain));

const tampered = chain.map((r, i) => (i === 1 ? { ...r, payload: { op: 999 } } : r));
check('alterar 1 byte invalida a cadeia', !verifyChain(tampered));

const reordered = [chain[0], chain[2], chain[1]];
check('reordenar invalida a cadeia', !verifyChain(reordered));

checkEq('canonicalJson ordena chaves recursivamente', canonicalJson({ z: 1, a: { y: 2, b: 3 } }), '{"a":{"b":3,"y":2},"z":1}');

finish('hash');
