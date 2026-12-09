# Despliegue en el servidor (Hetzner · `ssh hetzner`)

Mismo patrón que el resto de webs del servidor (p. ej. raquel.eulogioqt.com):

| Qué | Dónde |
|---|---|
| Código (clon del repo) | `/opt/github/salud` (eulogioqt:api) |
| Runtime | `/srv/salud/app` → `/opt/github/salud/app` |
| Datos (una BD por persona, fotos y copias) | `/srv/salud/private/usuarios/<usuario>/` |
| Cuentas y sesiones | `/srv/salud/private/usuarios.json`, `sesiones.json` |
| Servicio | `salud.service` · usuario `eulogioqt` · `127.0.0.1:7670` (no expuesto) |
| Web | nginx `sites-available/salud.eulogioqt.com` → HTTPS (Let's Encrypt, webroot `/var/www/letsencrypt`) |
| Atajo CLI | `/usr/local/bin/salud` |

Lo único público es `https://salud.eulogioqt.com` (web + `/api/…` + conector `/mcp`). Todo `/api/` y `/mcp` exigen sesión o token, salvo `/api/login`, `/api/cuentas` (nombres para la pantalla de entrada) y el OAuth del conector (`/.well-known/oauth-*`, `/oauth/register`, `/oauth/authorize` —pide sesión—, `/oauth/token`). Los clientes OAuth registrados se guardan en `/srv/salud/private/oauth_clientes.json`.

## Actualizar
**Desde Cowork (dic 2026):** los comandos de Claude van en una máquina Linux aparte, sin el `~/.ssh` ni el `.git` del
Windows. Para desplegar usa su propia clave: `Escritorio\Salud\_dev\despliegue\clave_despliegue` (autorizada en el
servidor con `autorizar.bat`; fuera de git). En la máquina: copiar la clave a `~/k` (chmod 600) y
`GIT_SSH_COMMAND="ssh -i ~/k -p 6922" git clone ssh://eulogioqt@135.181.93.157/opt/github/salud`; se hace commit y
`git push origin main` (el clon del servidor se actualiza solo) y por ssh `sudo -n systemctl restart salud` y
`git push origin main` desde el servidor (sube a GitHub). Para quitarle el acceso: borrar la línea
«claude-despliegue-salud» de `~/.ssh/authorized_keys` del servidor.

Claude empuja el código al clon del servidor (`git push hetzner main`, con `receive.denyCurrentBranch=updateInstead`) y ejecuta `bash /opt/github/salud/deploy/instalar.sh`.

## Cuentas
```
salud usuario-crear eulogio --nombre Eulogio --sexo H --nacimiento AAAA-MM-DD --altura 180
salud usuario-crear raquel --nombre Raquel --sexo M --nacimiento AAAA-MM-DD --altura 170
salud usuario-password raquel      # cambiar contraseña
salud usuario-token eulogio        # token de API para Claude/scripts
sudo systemctl restart salud
```

## Operar
`salud --usuario eulogio hoy` (mismos comandos que la CLI local).
