# Arquitectura inicial

## Estilo y límites

La aplicación se entrega como un **Modular Monolith**. Los límites internos siguen Clean
Architecture y Hexagonal Architecture: las reglas y contratos viven en el interior, y los detalles
de SQLite, filesystem, Pino y CLI quedan en adaptadores exteriores.

```mermaid
flowchart LR
  MAIN[Process entry point] --> CLI[Presentation / CLI]
  MAIN --> BOOT[Bootstrap]
  CLI --> DTO[Application DTO]
  BOOT --> APP[Application / use cases and ports]
  BOOT --> SQLITE[Infrastructure / SQLite adapter]
  BOOT --> CONFIG[Infrastructure / config and logging]
  APP --> DOMAIN[Domain]
  SQLITE --> APP
  SQLITE --> DOMAIN
```

El diagrama expresa dependencias de código y composición: el entry point carga la configuración
validada; Bootstrap instancia los adaptadores y entrega dependencias a los casos de uso. Las reglas
automáticas en
`.dependency-cruiser.cjs` comprueban las dependencias prohibidas y ciclos.

## Responsabilidad por capa

- **Domain**: `SocialPlatform`, `ProfileIdentity`, `Profile`, `ProfileEvent`, `ProfileStatus` y
  errores de dominio. La identidad usa plataforma + ID externo; solo si este no existe usa URL
  canónica HTTP(S) sin credenciales, query ni fragment. No se inspeccionan atributos biométricos ni
  ubicación.
- **Application**: define `ProfileEventStore`, DTO y el caso de uso `Doctor`. No conoce SQL, Pino,
  filesystem ni adaptadores de plataforma.
- **Infrastructure**: valida variables con Zod, crea logger Pino, abre/configura SQLite, ejecuta
  migraciones y adapta las consultas al contrato de Application.
- **Presentation**: analiza comandos y presenta resultado; no decide estados ni escribe SQL.
- **Bootstrap**: instancia configuración, logger, conexión, migrator, repositorio y caso de uso.

## Flujo de ejecución

1. `main.ts` resuelve ayuda/versión sin inicializar infraestructura.
2. Para `doctor` o `db:migrate`, carga el `.env` opcional dentro del límite de errores del proceso y
   después valida configuración.
3. Bootstrap configura el logger con `runId` y un módulo; abre SQLite y construye adaptadores.
4. La CLI invoca el caso de uso diagnóstico o el runner de migraciones.
5. En el cierre, la conexión se cierra. Errores llegan al límite de proceso con código y mensaje,
   sin ser convertidos en éxito.

## Configuración, logs y errores

Zod es la única fuente de validación/defaults para `NODE_ENV`, `LOG_LEVEL` y `DATABASE_PATH`.
Pino produce JSON con timestamp ISO, nivel, servicio, módulo y `runId`; los campos habituales para
credenciales/sesiones se censuran. El diseño evita enviar datos de perfil al logger.

Los errores se diferencian por capa: `DomainError`, `ApplicationError` e `InfrastructureError`
(incluidos `ConfigurationError`, `PersistenceError` y `ExternalDependencyError`). Las excepciones
no se ignoran: diagnósticos pueden recopilar fallos para mostrar todos los checks, y el proceso
devuelve código distinto de cero cuando hay un fallo crítico.
El conflicto de idempotencia pertenece a Application porque representa una violación del contrato
del puerto, no una particularidad de SQLite. `doctor` advierte sobre migraciones históricas sin
checksum, sin afirmar que su SQL pueda validarse retroactivamente.

## Persistencia

`better-sqlite3` es el driver local. La conexión habilita claves foráneas, `busy_timeout` y
sincronización `FULL`, y exige que SQLite confirme WAL para bases en archivo (`memory` para
`:memory:`). `MigrationRunner` aplica SQL numerado en orden y registra cada migración junto a su
checksum SHA-256; el SQL y su marca se escriben en una transacción inmediata. Un checksum distinto
para una migración aplicada produce drift. Filas antiguas sin checksum permanecen `NULL` y se
informan como no verificadas.

La primera migración crea:

- `profiles`: proyección compacta del estado actual y tiempos.
- `profile_identities`: identidad única por plataforma y tipo, con una identidad primaria.
- `profile_aliases`: alias no duplicados por perfil.
- `profile_events`: historial append-only, clave idempotente única y clave foránea al perfil.

`SqliteProfileEventStore.append` realiza resolución/creación de perfil, inserción del evento y
actualización de la proyección dentro de la misma transacción inmediata. Los triggers impiden
editar/borrar eventos. Una colisión de idempotencia idéntica devuelve el resultado existente; una
clave reutilizada con contenido distinto produce error. Identidades y claves también se protegen
con restricciones SQLite. Para eventos con el mismo timestamp, el estado proyectado se determina
por `idempotency_key` en orden lexicográfico, no por orden de inserción.

La tabla de eventos ofrece trazabilidad inicial. Decisiones de revisión humana y contactos
gestionados manualmente se añadirán con modelos/casos de uso explícitos cuando se implementen;
no se almacena ahora contenido de perfiles ni datos de contacto.

## Testing

- **Unit**: identidad/value objects, configuración, diagnóstico y parsing CLI.
- **Integration**: migraciones, restricciones SQLite, append-only, rollback de evento + proyección,
  idempotencia, integridad/checksums de migraciones, journal efectivo y persistencia tras reabrir
  la base. La CLI también se prueba como proceso hijo aislado.
- **Contract**: suite reutilizable para el puerto `ProfileEventStore`, ejecutada contra el adapter
  SQLite; un adapter futuro deberá reutilizarla.
- **Fixtures/helpers**: eventos sintéticos y base temporal única por prueba, limpiada al terminar.

Vitest usa Node, cobertura V8 y no realiza llamadas de red. CI ejecuta `npm run validate` en Linux y
Windows usando Node 26.
