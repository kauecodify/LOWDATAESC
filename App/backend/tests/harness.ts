export let failures = 0;
export let passed = 0;

export function check(name: string, cond: boolean): void {
  if (cond) {
    passed += 1;
    console.log('  PASS ' + name);
  } else {
    failures += 1;
    console.error('  FAIL ' + name);
  }
}

export function checkEq(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log('  PASS ' + name);
  } else {
    failures += 1;
    console.error('  FAIL ' + name + ' | esperado=' + JSON.stringify(expected) + ' obtido=' + JSON.stringify(actual));
  }
}

export function finish(suite: string): void {
  console.log('[' + suite + '] ' + passed + ' verificações, ' + failures + ' falhas');
  if (failures > 0) process.exit(1);
}

export async function throwsGuardrail(fn: () => Promise<unknown> | unknown, code: string): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (err) {
    return (err as Error).message.includes('[' + code + ']') || (err as { code?: string }).code === code;
  }
}
