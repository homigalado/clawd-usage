# Clawd Usage

O programa do PC que mantém o Clawd Usage em dia com o seu uso do Claude Code.
[En español](#en-español)

## Instalar

Você precisa do Claude Code, do [Node.js 20 ou mais novo](https://nodejs.org) e do [Git](https://git-scm.com).

1. Num terminal:

   ```
   claude plugin install clawd-usage --marketplace homigalado/clawd-usage
   ```

2. Ligue o Clawd Usage no USB.
3. Abra uma sessão nova do Claude Code. O aparelho acorda em alguns segundos.

No Linux, o seu usuário precisa poder usar a porta serial: `sudo usermod -aG dialout $USER` (no Arch, `uucp` no lugar
de `dialout`), depois saia da conta e entre de novo.

## Atualizações

O programa procura versões novas uma vez por dia. A nova começa a valer na próxima sessão do Claude Code e, quando traz
novidades para o aparelho, atualiza ele pelo cabo em menos de um minuto.

Para decidir você mesmo, desligue "Atualizar sozinho" em `/config`, no Claude Code. Para atualizar na hora:

```
claude plugin update clawd-usage@clawd-usage
```

## Privacidade

O aparelho não guarda senha nem login. O programa usa o login do Claude Code que já está no seu PC só para perguntar à
Anthropic quanto você usou. Para o aparelho vão, pelo cabo, o uso e os nomes das contas e dos projetos que aparecem na tela.

Nada é enviado para nós. A internet serve para consultar a Anthropic e para buscar versões novas no GitHub e no npm.

## Remover

```
claude plugin uninstall clawd-usage@clawd-usage
```

O programa para de vez quando você reiniciar o PC.

## Licença

Todos os direitos reservados: não é permitido copiar, revender ou recriar, nem com inteligência artificial. Veja [LICENSE](LICENSE) e os [créditos de terceiros](THIRD-PARTY-NOTICES.txt).

---

## En español

El programa de la PC que mantiene tu Clawd Usage al día con tu uso de Claude Code.

### Instalar

Necesitás Claude Code, [Node.js 20 o más nuevo](https://nodejs.org) y [Git](https://git-scm.com).

1. En una terminal:

   ```
   claude plugin install clawd-usage --marketplace homigalado/clawd-usage
   ```

2. Conectá el Clawd Usage por USB.
3. Abrí una sesión nueva de Claude Code. El aparato se despierta en unos segundos.

En Linux, tu usuario tiene que poder usar el puerto serie: `sudo usermod -aG dialout $USER` (en Arch, `uucp` en lugar de
`dialout`), después cerrá la sesión y volvé a entrar.

### Actualizaciones

El programa busca versiones nuevas una vez por día. La nueva empieza a usarse en la próxima sesión de Claude Code y,
cuando trae novedades para el aparato, lo actualiza por el cable en menos de un minuto.

Para decidirlo vos, apagá "Atualizar sozinho / Actualizar solo" en `/config`, en Claude Code. Para actualizar en el momento:

```
claude plugin update clawd-usage@clawd-usage
```

### Privacidad

El aparato no guarda contraseñas ni sesiones. El programa usa la sesión de Claude Code que ya está en tu PC solo para
preguntarle a Anthropic cuánto usaste. Al aparato le llegan, por el cable, el uso y los nombres de las cuentas y de los
proyectos que aparecen en la pantalla.

No nos envía nada. Internet se usa para consultar a Anthropic y para buscar versiones nuevas en GitHub y npm.

### Quitar

```
claude plugin uninstall clawd-usage@clawd-usage
```

El programa se detiene del todo cuando reiniciás la PC.

### Licencia

Todos los derechos reservados: no está permitido copiar, revender ni recrear, tampoco con inteligencia artificial. Mirá [LICENSE](LICENSE) y los [créditos de terceros](THIRD-PARTY-NOTICES.txt).
