# ADR 0001: Base técnica y arquitectura inicial

- **Estado:** Aceptado
- **Fecha:** 2026-12-20

## Contexto

Se necesita iniciar una aplicación local mantenible para organizar y revisar perfiles públicos
autorizados, sin implementar todavía integraciones ni el motor de descubrimiento. La base debe
preservar límites claros, permitir pruebas locales y mantener trazabilidad de forma transaccional.

## Decisiones

### TypeScript y ESM

Se seleccionan TypeScript en modo estricto, ESM y NodeNext para detectar errores de tipos antes de
ejecutar y mantener imports explícitos compatibles con Node. Node 26 LTS es el runtime fijado en
`.nvmrc`, `engines` y CI. TypeScript se elige en vez de JavaScript sin tipos por la cantidad de
contratos entre capas y los cambios esperados del modelo.

**Consecuencias:** hay build/typecheck y dependencias de desarrollo adicionales; el runtime
compilado es JavaScript ESM estándar.

### Modular Monolith, Clean Architecture y Hexagonal Architecture

Se mantiene un único paquete desplegable, con módulos y dirección de dependencias controlados. Los
puertos pertenecen a Application y los adaptadores concretos a Infrastructure; Bootstrap ensambla
las implementaciones. Esto permite probar casos de uso y contratos sin redes ni SQLite.

**Alternativas consideradas:** microservicios (demasiado coste para una app local inicial) y una
estructura por capas tradicional con dependencias hacia infraestructura (acopla el dominio y hace
más difícil sustituir persistencia).

**Consecuencias:** hay más archivos y disciplina de imports; dependency-cruiser hace verificables
las reglas y ciclos.

### SQLite

Se seleccionan SQLite y `better-sqlite3` como persistencia local. El driver es estable, mantenido,
con API síncrona apropiada para una CLI de un solo proceso y probado por su proyecto en Node 26 y
Windows. La integridad, idempotencia y límites de transacción se expresan también en restricciones
SQL.

El historial inicial es append-only, con proyección de estado transaccional; no se introduce un
sistema Event Sourcing completo. Las migraciones son SQL versionado forward-only. El runtime
síncrono es una decisión local y se reevaluará si la aplicación se convierte en servidor concurrente.

**Alternativas consideradas:** servidor de base de datos (innecesario para operación local), driver
SQLite asíncrono (más indirección para este único proceso) y almacenamiento JSON (sin restricciones
relacionales/transacción adecuada para historial e idempotencia).

### CLI

Se selecciona una CLI con comandos explícitos porque el primer ámbito es local y no requiere
servidor. Help/version no inicializan infraestructura; `doctor` diagnostica el runtime, config,
ruta, conexión y migraciones. La lógica de comandos queda separada del dominio.

**Alternativas consideradas:** API web o interfaz gráfica (no solicitadas y añadirían componentes
de ejecución y seguridad antes de validar el modelo).

### Zod, Vitest, ESLint, Prettier, Pino y GitHub Actions

Zod valida la frontera de configuración; Vitest cubre unidad, integración y contratos; ESLint y
Prettier mantienen reglas/formato; dependency-cruiser detecta dependencias/ciclos; Pino aporta
logging estructurado con redacción; GitHub Actions ejecuta validaciones en cada push/PR.

**Consecuencias:** se incorpora coste de tooling, pero su ejecución está automatizada en
`npm run validate` y CI.

## Privacidad y seguridad

La identidad usa una clave externa estable o, como alternativa, una URL canónica HTTP(S). No usa
fotografías, reconocimiento facial ni ubicación. El almacenamiento local y secretos están
ignorados por Git. Las fuentes futuras deberán ser públicas y autorizadas, respetar permisos y
condiciones, y mantener decisiones de contacto bajo revisión humana.
