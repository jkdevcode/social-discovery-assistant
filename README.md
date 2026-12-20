# Social Discovery Assistant

Aplicación local para descubrir, organizar, filtrar y revisar perfiles públicos de fuentes
autorizadas. Esta inicialización establece la infraestructura y los límites arquitectónicos; no
incluye conectores con redes sociales ni búsquedas de perfiles.

## Objetivo y alcance actual

El proyecto prepara una base local, testeable y extensible para futuras funcionalidades. Incluye
configuración validada, logging estructurado, almacenamiento SQLite con migraciones versionadas,
contratos de identidad/eventos, una CLI básica y comprobaciones automatizadas.

La CLI actual ofrece `--help`, `--version`, `doctor` y `db:migrate`. La persistencia inicial registra
identidades, alias, eventos append-only y una proyección transaccional de estado. No hay scraping,
automatización de contacto ni acceso a perfiles privados.

## Stack

- Node.js 26 LTS (fijado en `.nvmrc` a 26.15.1) y npm.
- TypeScript 6, ESM y modo estricto.
- Zod para validar configuración.
- SQLite mediante `better-sqlite3`.
- Pino para logs estructurados.
- Vitest y cobertura V8.
- ESLint, Prettier y dependency-cruiser.
- GitHub Actions en Node.js 26.

Las versiones directas están fijadas en `package.json` y resueltas en `package-lock.json`. Node 26
es requisito de instalación, compilación y ejecución.

## Requisitos e instalación

Instala Node 26.15.1 con NVM for Windows u otro gestor compatible y selecciona esa versión:

```powershell
nvm install 26.15.1
nvm use 26.15.1
npm ci
Copy-Item .env.example .env
```

En macOS/Linux, copia `.env.example` a `.env` con `cp`. `.env` está excluido de Git y no debe
contener credenciales reales. La aplicación carga `.env` con la API de Node solo si el fichero
existe; variables exportadas en el proceso tienen prioridad.

## Configuración

| Variable        | Default                          | Descripción                                                    |
| --------------- | -------------------------------- | -------------------------------------------------------------- |
| `NODE_ENV`      | `development`                    | `development`, `test` o `production`.                          |
| `LOG_LEVEL`     | `info`                           | `trace`, `debug`, `info`, `warn`, `error`, `fatal` o `silent`. |
| `DATABASE_PATH` | `./data/social-discovery.sqlite` | Ruta local de SQLite; se normaliza a absoluta.                 |

La configuración se valida una vez al iniciar. Un valor inválido detiene el comando con un error
legible. No se registran tokens, cookies, sesiones ni contenido de perfiles.

## Ejecución

```sh
npm run dev
npm run doctor
npm run db:migrate
npm run build
npm start
```

`doctor` informa el runtime, la configuración, la accesibilidad del directorio de datos, la
conexión SQLite y el estado de las migraciones. Las migraciones pendientes son una advertencia;
aplícalas con `npm run db:migrate`. Los comandos de ayuda y versión no requieren configuración ni
acceso a la base de datos:

```sh
npm run dev -- --help
npm run dev -- --version
```

## Pruebas y calidad

```sh
npm test
npm run test:watch
npm run test:unit
npm run test:integration
npm run test:contract
npm run test:cli
npm run test:coverage
npm run typecheck
npm run lint
npm run lint:fix
npm run format
npm run format:check
npm run architecture:check
npm run validate
```

`validate` ejecuta comprobación de tipos, ESLint, Prettier, reglas de dependencias/ciclos, pruebas
con cobertura y build. Las pruebas SQLite usan archivos temporales aislados y no llaman a servicios
externos. `test:cli` lanza procesos hijos con una allowlist de variables de entorno y bases de datos
temporales.

## Arquitectura

El proyecto es un monolito modular con Clean Architecture y puertos/adaptadores:

- `src/domain`: identidades, plataforma, eventos, estados y errores de dominio.
- `src/application`: contratos de persistencia, DTO y caso de uso de diagnóstico.
- `src/infrastructure`: configuración, logging, SQLite, migraciones y adaptadores.
- `src/presentation/cli`: parsing y salida CLI, sin reglas de negocio.
- `src/bootstrap`: composición de implementaciones concretas.
- `migrations`: SQL versionado.
- `test`: unitarias, integración, contratos, fixtures y helpers.
- `docs/architecture`: responsabilidades, dependencias y estrategias técnicas.
- `docs/decisions`: registros de decisiones (ADR).

`dependency-cruiser` comprueba ciclos y dependencias prohibidas entre capas. El dominio no importa
Application, Infrastructure, Presentation ni Bootstrap; Bootstrap es el único punto de composición.

## Persistencia y privacidad

El esquema local mantiene perfiles, identidades únicas por plataforma, alias y eventos append-only.
La inserción de un evento y la actualización de la proyección del estado ocurren en una única
transacción SQLite. Una clave de idempotencia única evita duplicados y una reutilización con
contenido distinto se rechaza. Las migraciones solo avanzan; un fallo transaccional revierte tanto
el evento como la proyección. Las migraciones nuevas guardan el checksum SHA-256 del SQL y detectan
drift aunque se mantengan la versión y el nombre. Las filas heredadas sin checksum siguen como
`NULL` y `doctor` las advierte como no verificables; no se les atribuye una verificación retroactiva.

La conexión comprueba el modo de journal efectivo: WAL para bases en archivo y `memory` para
`:memory:`. Los sidecars SQLite de WAL, SHM y rollback journal están excluidos de Git. Si dos eventos
de estado tienen igual timestamp, la proyección desempata mediante `idempotency_key` lexicográfica,
independientemente del orden de inserción.

La identidad se basa en plataforma más identificador externo estable y usa URL canónica HTTP(S)
solo como alternativa cuando no existe ID estable. La URL alternativa rechaza credenciales, query
strings y fragments para evitar persistir tokens o parámetros de seguimiento. No se usan fotografías,
reconocimiento facial ni ubicación para identificar personas.

Los ficheros de datos, bases SQLite, logs, `.env`, `node_modules`, builds y cobertura están excluidos
de Git. En futuras fases, solo se deben usar fuentes públicas autorizadas, respetar condiciones y
límites de plataformas y mantener la decisión de contacto bajo revisión humana.

## Limitaciones conocidas

- No hay fuentes, búsqueda, filtros funcionales ni motor de descubrimiento.
- El modelo de persistencia es inicial; decisiones humanas y contactos gestionados manualmente
  requerirán casos de uso/tablas específicos antes de guardar esos datos.
- `better-sqlite3` es síncrono; es apropiado para esta CLI local, no para cargas concurrentes de
  servidor sin una reevaluación.
- Migraciones versionadas son forward-only; no se implementan migraciones `down`.
- El SQL histórico de migraciones heredadas sin checksum no puede validarse retroactivamente; queda
  identificado como no verificado en `doctor`.
