import { totpNow, verifyTotp } from '../src/domain/totp';
import { check, checkEq, finish } from './harness';

const secret = 'JBSWY3DPEHPK3PXP';
const now = 1730000000000;
checkEq('formato 6 digitos', /^\d{6}$/.test(totpNow(secret, now)), true);
check('token atual verificado com sucesso', verifyTotp(totpNow(secret, now), secret, now));
check('token do passo anterior dentro da janela', verifyTotp(totpNow(secret, now - 30_000), secret, now));
check('token arbitrario rejeitado', !verifyTotp('000000', secret, now));
check('formato invalido rejeitado', !verifyTotp('12345', secret, now));
check('formato nao numerico rejeitado', !verifyTotp('abcdef', secret, now));

finish('totp');
