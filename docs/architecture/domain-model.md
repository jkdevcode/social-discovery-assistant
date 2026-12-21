# Modelo de dominio (Fase A)

## Alcance

La Fase A implementa el modelo de dominio puro de `social-discovery-assistant`: identidad de
cuentas, alias históricos, asociaciones explícitas, observaciones públicas/autorizadas, criterios y
evaluación pura de filtros, revisión humana, política `DoNotContact`, interacciones manuales de
contacto y eventos tipados.

Queda deliberadamente fuera de esta fase:

- persistencia nueva, cambios al esquema SQLite o migraciones;
- adaptadores de fuentes, llamadas externas, scraping, Playwright o descubrimiento real;
- casos de uso de Application, comandos CLI o automatización de cuentas;
- reconocimiento facial, inferencia de ubicación física o almacenamiento de publicaciones
  completas.

El dominio no importa Application, Infrastructure, Presentation ni Bootstrap. Las reglas se
comprueban con `dependency-cruiser` y las pruebas unitarias no usan red ni SQLite.

## Identidad, alias y asociaciones

### `Profile` (`src/domain/entities/profile.ts`)

Representa **una cuenta de una plataforma**, nunca a una persona. Su identidad canónica es un
`ProfileIdentity` (plataforma + identificador). Campos y proyecciones:

- `id`, `identity`, `platform` (derivada de `identity`), `firstSeenAt`, `lastEventAt`;
- `reviewStatus`: proyección de la última decisión de revisión (`PendingReview` por defecto);
- `existenceStatus`: `Active` o `Archived` (`archive()` es idempotente);
- `aliases`: alias históricos no canónicos, sin duplicados y de la misma plataforma;
- `status`: **proyección legada** conservada solo para compatibilidad con el adaptador SQLite
  existente. No debe usarse en reglas nuevas.

Reglas:

- `Profile.create` acepta el estado legado (`status`) o el nuevo (`reviewStatus`); si se pasan
  ambos deben ser coherentes. `Contacted` legado se proyecta como `Approved`. Puede recibir una
  `ProfileReview` del mismo perfil para conservar su historial; si solo se dispone de la proyección
  legada, el historial no se puede reconstruir.
- `addAlias` es inmutable: devuelve un nuevo `Profile`; rechaza alias de otra plataforma
  (`InvalidProfileStateError`) y duplicados (`DuplicateProfileAliasError`).
- `applyReview(review)` acepta solo una continuación del historial de revisión retenido por el
  perfil. Rechaza una revisión reiniciada o de otro perfil; `DoNotContact` solo puede salir mediante
  una decisión explícita válida registrada en esa continuación. No crea ni modifica interacciones.
- Ningún método fusiona identidades ni cambia la plataforma del perfil.

### `ProfileIdentity` y `SocialPlatform`

- `SocialPlatform` normaliza un slug (`minúsculas`, `[a-z0-9]` separado por guiones).
- `ProfileIdentity.create(platform, input)` prefiere siempre `externalId` estable y, solo si no
  existe, acepta `canonicalUrl` HTTP(S).
- El ID externo se recorta, admite 1–512 caracteres imprimibles y rechaza caracteres de control.
- La URL canónica se recorta, limita a 2048 caracteres, rechaza espacios/controles, protocolos
  distintos de HTTP(S), credenciales, query strings y fragments. `URL` normaliza esquema, host y
  puerto por defecto.
- `key` es determinista (`plataforma + tipo + identificador` con separador NUL) y `equals` compara
  por `key`. Un username nunca se convierte en identidad canónica.

### `ProfileAlias` (`src/domain/value-objects/profile-alias.ts`)

Value object inmutable para identificadores históricos:

- `type`: `Username`, `LegacyUsername` u `OtherIdentifier`;
- `platform`, `value`, `source`, `recordedAt` normalizado a UTC ISO-8601;
- para usuarios se recorta, se elimina un `@` inicial y se rechazan espacios interiores; se
  conserva mayúsculas/minúsculas porque las reglas de cada plataforma son específicas;
- `key = plataforma + tipo + valor`; `equals` compara por `key`;
- `source` (1–100) y `recordedAt` son obligatorios para trazabilidad.

Los usernames se tratan siempre como alias. Una futura fuente con garantía específica podrá
aportar un ID externo estable; el dominio no deduce identidad a partir de un alias.

### `ProfileAssociation` (`src/domain/entities/profile-association.ts`)

Entidad independiente que vincula explícitamente dos cuentas de **plataformas distintas** sin
fusionarlas:

- `id`, `sourceProfileId`, `sourcePlatform`, `targetProfileId`, `targetPlatform`;
- `evidenceKind`: `OfficialCrossLink`, `VerifiedOwnership` o `ManualConfirmation`;
- `evidenceReference`, `confirmedBy`, `confirmedAt` obligatorios.

Rechaza autosociaciones, plataformas iguales, evidencias vacías o tipos no soportados. Si la
evidencia es una URL HTTP(S), rechaza credenciales, query y fragment para no persistir secretos o
parámetros de seguimiento. No existe fábrica para asociaciones inferidas o automáticas.

## Observaciones y filtros

### `ProfileObservation` (`src/domain/entities/profile-observation.ts`)

Instantánea de campos observados explícitamente (públicos o de fuente autorizada):

- `id`, `profileId`, `platform`, `observedAt`, `source`, `provenance` (`PublicDeclared` o
  `AuthorizedSource`);
- campos `location` (ubicación declarada, nunca inferida), `followersCount`, `accountType`,
  `categories`, `languages`;
- cada campo es un `ObservedField<T>`:
  - `{ availability: 'available', value }`: valor conocido y validado;
  - `{ availability: 'unknown' }`: aún no se conoce;
  - `{ availability: 'unavailable' }`: la fuente/plataforma no ofrece ese campo.

`unknown` y `unavailable` no llevan valor, por lo que un contador de seguidores desconocido nunca
puede confundirse con `0`. Las listas conocidas vacías son valores conocidos, no desconocidos.
Ubicación, categorías y lenguajes se normalizan (minúsculas, espacios colapsados, sin duplicados y
ordenados); los lenguajes usan un formato tipo BCP-47 (`es`, `en-us`). La disponibilidad por campo
es el mecanismo que evita asumir que todas las plataformas exponen los mismos datos.

### `DiscoveryCriteria` (`src/domain/value-objects/discovery-criteria.ts`)

Criterios declarativos opcionales: `locations`, `followers { min?, max? }`, `accountTypes`,
`categories`, `languages`, `maxObservationAgeDays` y `unknownValuesPolicy`
(`SeparateReview` por defecto, o `Exclude`). Todos son opcionales; unos criterios vacíos son
válidos. Se validan y normalizan listas, rangos de seguidores (enteros seguros ≥ 0, al menos un
límite, `min <= max`), frescura (entero 0–36500 días) y política.

### Evaluación pura (`src/domain/services/discovery-filter-evaluator.ts`)

`evaluateDiscoveryCriteria(criteria, observation | undefined, { evaluatedAt })` es determinista:
no lee reloj ni entorno. Devuelve por criterio y en conjunto uno de tres estados:

- `MATCH`: todos los criterios configurados coinciden;
- `NO_MATCH`: al menos un criterio conocido no coincide (domina sobre `UNKNOWN`);
- `UNKNOWN`: no hay ningún `NO_MATCH` y falta algún dato o capacidad.

Cada razón es estructurada: `{ code, criterion, field }` con códigos como `LOCATION_MATCH`,
`FOLLOWERS_BELOW_MINIMUM`, `FOLLOWERS_UNKNOWN`, `SOURCE_CAPABILITY_UNAVAILABLE`,
`OBSERVATION_STALE`, etc. Los resultados incluyen todas las razones en orden determinista
(ubicación, seguidores, tipo de cuenta, categorías, lenguajes, frescura).

Reglas destacadas:

- Un valor `unknown` produce `UNKNOWN` con el código del campo (`FOLLOWERS_UNKNOWN`, etc.).
- Un valor `unavailable` produce `UNKNOWN` añadiendo `SOURCE_CAPABILITY_UNAVAILABLE`.
- Una observación ausente produce `UNKNOWN` en todos los criterios configurados
  (`OBSERVATION_FRESHNESS_UNKNOWN` para frescura).
- Un `0` conocido con mínimo 1 produce `NO_MATCH` (`FOLLOWERS_BELOW_MINIMUM`), nunca `UNKNOWN`.
- El rango de seguidores es inclusivo en ambos límites.
- La frescura compara `evaluatedAt - observedAt` con `maxObservationAgeDays`; exactamente en el
  límite es fresca y un milisegundo más es `OBSERVATION_STALE`.
- `disposition` traduce el resultado para consumidores: `match`, `no-match`, `separate-review` o
  `exclude`. La política `Exclude` solo cambia la disposición de `UNKNOWN` a `exclude`; el estado
  del filtro sigue siendo `UNKNOWN`, manteniendo a los desconocidos clasificados aparte.

## Revisión y `DoNotContact`

### `ReviewDecision` (`src/domain/entities/review-decision.ts`)

Registro inmutable de una decisión humana:

- `id`, `profileId`, `decision` (`PendingReview | Approved | Rejected | DoNotContact`);
- `reasonCode` (`Relevant`, `NotRelevant`, `ContactNotDesired`, `ReopenForReview`,
  `RemoveDoNotContact`, `Other`), `note?`, `decidedBy`, `decidedAt`, `provenance` (`Manual`);
- `Other` exige `note` no vacía; la nota se recorta y admite hasta 1000 caracteres imprimibles;
- cada `decision` solo admite códigos de razón compatibles (por ejemplo `Approved` requiere
  `Relevant` u `Other`; `RemoveDoNotContact` solo con `PendingReview`).

### `ProfileReview` (`src/domain/entities/profile-review.ts`)

Historial y proyección de revisión de un perfil. Empieza en `PendingReview` sin decisiones.
`history` conserva todas las decisiones en orden; `currentStatus` es la proyección de la última.

Transiciones (`record`):

- desde `PendingReview`: puede pasar a `Approved`, `Rejected` o `DoNotContact`; no puede repetir
  `PendingReview`;
- desde `Approved` o `Rejected`: puede cambiar a otro estado distinto, incluido `DoNotContact` o
  reabrir a `PendingReview` con `ReopenForReview`/`Other`;
- desde `DoNotContact`: **solo** se permite `PendingReview` con razón `RemoveDoNotContact`; retirar
  `DoNotContact` exige esa acción y motivo expresa. No se puede aprobar, rechazar ni volver a
  `DoNotContact` directamente;
- `RemoveDoNotContact` solo es válido si `DoNotContact` está activo;
- no se permiten decisiones sobre el mismo estado;
- las decisiones deben pertenecer al mismo perfil y ser cronológicamente no decrecientes (empates
  permitidos; el orden del historial decide la proyección).

`fromHistory(profileId, history)` reconstruye y valida la secuencia aplicando las mismas reglas.
`restoreProjection(profileId, status)` representa una proyección legada cuyo historial no está
disponible; no inventa decisiones. Las nuevas decisiones se registran desde esa instancia. El
adaptador SQLite actual no persiste el historial, por lo que Application deberá cargar y conservar
la revisión autoritativa cuando exista un caso de uso de revisión. `Profile.applyReview` protege el
agregado retenido, pero el estado legado por sí solo no permite verificar una secuencia después de
descartar y reconstruir el objeto. Hasta que Application cargue el historial completo, una
proyección escalar no debe usarse como autoridad para reemplazar una revisión existente.

### Política `DoNotContact` (`src/domain/services/do-not-contact-policy.ts`)

- `blocksOutboundProposal(status)` es verdadero solo para `DoNotContact`.
- `assertOutboundProposalAllowed(status)` lanza `DoNotContactBlockedError`
  (`DO_NOT_CONTACT_BLOCKED`).
- `isValidRemovalDecision(decision)` exige `PendingReview` + `RemoveDoNotContact`.
- La política bloquea **nuevas propuestas salientes**; no impide registrar una conexión ya
  existente ni cambia el historial de revisión.

## Interacciones manuales de contacto

### `ContactInteraction` (`src/domain/entities/contact-interaction.ts`)

Entidad independiente de `Profile` (cada intento tiene su propio `id`). Campos: `id`, `profileId`,
`type` (`OutboundRequest` o `ManualConnection`), `status`, `initiatedBy`, `startedAt`, `updatedAt`
e `history` de cambios `{ status, occurredAt, recordedBy }`.

Estados y transiciones:

- `startOutboundRequest({ profile, profileId, ... })` crea una `OutboundRequest` en
  `RequestPending`. Exige que `profileId` corresponda al `Profile` recibido y consulta su
  `reviewStatus`, no un enum libre del caller. `DoNotContact` lanza `DoNotContactBlockedError`;
  otros estados no bloquean la propuesta.
- `Profile` es un snapshot de dominio, no una lectura transaccional. Esta validación evita
  desacoplar estado e identidad dentro de la llamada, pero no detecta por sí sola un `Profile`
  obsoleto. El contrato mínimo pendiente de Application es una operación que, en una misma unidad
  transaccional SQLite, cargue la revisión actual por `profileId`, cree la interacción usando ese
  `Profile` y persista la interacción; si falla cualquier paso, no debe quedar registrada. No
  existe actualmente ese caso de uso ni un puerto que garantice dicha atomicidad.
- `recordManualConnection(...)` crea una `ManualConnection` directamente en
  `ConnectionEstablished`; representa una conexión ya existente y no es una propuesta saliente.
- `cancelRequest`: solo desde `RequestPending` hacia `RequestCancelled` (terminal). Una
  cancelación no se reabre, no se convierte en conexión y no genera automáticamente otro intento.
  Un nuevo intento requiere crear explícitamente otra interacción con otro `id`.
- `establishConnection`: solo desde `RequestPending` hacia `ConnectionEstablished`.
- `startConversation`: solo desde `ConnectionEstablished` hacia `ConversationStarted`
  (terminal). No se puede iniciar conversación directamente desde una solicitud pendiente ni
  desde una cancelada; conexión establecida y conversación iniciada son acontecimientos distintos.
- Los timestamps deben ser válidos y no anteriores al estado previo (empates permitidos); cada
  transición añade una entrada al historial. `recordedBy` es opcional y por defecto usa el autor
  inicial. Estados terminales (`RequestCancelled`, `ConversationStarted`) no admiten más cambios.

## Eventos de dominio tipados

`ProfileEvent` (`src/domain/entities/profile-event.ts`) es una unión discriminada por `type` con
sobre común `{ identity, idempotencyKey, occurredAt }`. Solo la variante `legacy.profile-event`
extiende el sobre con `statusAfter?`. `assertValidProfileEvent` valida en runtime la forma del
evento, el payload de su variante y rechaza `statusAfter` en eventos tipados. El adaptador SQLite
invoca esa validación antes de abrir la transacción; su proyección heredada considera únicamente
eventos legados.

| `type`                           | Fábrica                                   | `payload`                                                                      | Timestamp tomado de |
| -------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------ | ------------------- |
| `profile.registered`             | `createProfileRegisteredEvent`            | `profileId`                                                                    | entrada             |
| `profile.alias-recorded`         | `createProfileAliasRecordedEvent`         | `profileId`, `platform`, `aliasType`, `aliasValue`, `source`, `recordedAt`     | alias               |
| `profile.association-confirmed`  | `createProfileAssociationConfirmedEvent`  | datos de la asociación y su evidencia                                          | asociación          |
| `profile.observation-recorded`   | `createProfileObservationRecordedEvent`   | instantánea estructurada de la observación y sus campos                        | observación         |
| `review.decision-recorded`       | `createReviewDecisionRecordedEvent`       | `decisionId`, `profileId`, decisión, razón, `note?`, autor, fecha, procedencia | decisión            |
| `contact.request-pending`        | `createContactRequestPendingEvent`        | `interactionId`, `profileId`, tipo, autor, `requestedAt`                       | interacción         |
| `contact.request-cancelled`      | `createContactRequestCancelledEvent`      | `interactionId`, `profileId`, tipo, `cancelledAt`, `recordedBy`                | interacción         |
| `contact.connection-established` | `createContactConnectionEstablishedEvent` | `interactionId`, `profileId`, tipo, `connectedAt`, `recordedBy`                | interacción         |
| `contact.conversation-started`   | `createContactConversationStartedEvent`   | `interactionId`, `profileId`, tipo, `conversationStartedAt`, `recordedBy`      | interacción         |

Las fábricas también están agrupadas en el objeto runtime `ProfileEvent` (`ProfileEvent.profileRegistered(...)`,
etc.). Las validaciones de cada evento comprueban coherencia entre identidad/plataforma y entidad
(por ejemplo, un evento de asociación debe usar la plataforma de origen; uno de conversación exige
una interacción en `ConversationStarted`).

Privacidad: los payloads no incluyen credenciales, tokens, cookies ni contenido completo de
publicaciones. `ProfileIdentity` y las referencias de evidencia rechazan URLs con credenciales,
query o fragment. Las notas de revisión son texto de operador y deben mantenerse libres de
secretos por parte de la capa de aplicación.

### Puente de compatibilidad legado y persistencia (Entrega 2)

- `ProfileStatus` conserva los valores persistidos `unreviewed`, `accepted`, `dismissed`,
  `contacted` y `do-not-contact`. La migración `002` permite `do-not-contact` en las proyecciones
  SQLite sin alterar el checksum ni el contenido histórico de `001`.
- `Profile.create` sigue aceptando `{ id, identity, status, firstSeenAt, lastEventAt }`.
- `ProfileEvent.create` (y `ProfileEvent.create(...)`) se mantiene como fábrica legada
  `createLegacyProfileEvent`: valida tipo, clave, timestamp y `statusAfter` como antes, y devuelve
  la variante `legacy.profile-event` con `payload: { legacyType }` y `statusAfter` opcional. El
  adaptador guarda `event_type`, `status_after` y el payload completo, incluido `legacyType`.
- Cada fila nueva guarda `event_schema_version = 1` y `payload_json` canónico con todos los campos
  del payload de la variante. Identidad, tipo, timestamp, clave idempotente y estado legado se
  conservan en columnas; `payload_json` conserva el payload completo. Los eventos tipados no llevan
  `statusAfter` y no alteran la proyección legada.
- La migración `002` conserva filas anteriores como `event_schema_version = 0` y
  `payload_json = NULL`: son historial incompleto, no payloads recuperados. Si una clave idempotente
  corresponde a una fila incompleta, el store lanza `IdempotencyConflictError` con razón
  `historical-payload-unavailable`, porque no puede demostrar equivalencia.
- La idempotencia de filas nuevas compara versión, tipo, timestamp, identidad, estado de proyección y
  payload completo. El serializador de Infrastructure ordena recursivamente claves de objetos,
  conserva el orden de arrays y rechaza valores no representables de forma determinista.

## Errores de dominio

Todos extienden `DomainError` y exponen `code`:

`InvalidSocialPlatformError`, `InvalidProfileIdentityError`, `InvalidProfileStateError`,
`InvalidProfileEventError`, `InvalidProfileAliasError`, `DuplicateProfileAliasError`,
`InvalidProfileAssociationError`, `InvalidProfileObservationError`,
`InvalidDiscoveryCriteriaError`, `InvalidFilterEvaluationError`, `InvalidProfileReviewError`,
`InvalidReviewDecisionError`, `InvalidReviewTransitionError`, `DoNotContactBlockedError`,
`InvalidContactInteractionError`, `InvalidContactInteractionTransitionError`.

## Pruebas unitarias

- `profile.test.ts`: proyección legada/nueva, alias, archivo, `applyReview`, errores.
- `profile-identity.test.ts`: precedencia ID externo/URL, normalización segura, claves.
- `profile-alias.test.ts`: normalización de usuarios, tipos, igualdad, validación.
- `profile-association.test.ts`: asociación explícita entre plataformas, evidencias seguras.
- `profile-observation.test.ts`: disponibilidad `available`/`unknown`/`unavailable`, cero conocido,
  normalización y validación de campos.
- `discovery-criteria.test.ts`: normalización y validación de criterios.
- `discovery-filter-evaluator.test.ts`: `MATCH`/`NO_MATCH`/`UNKNOWN`, razones estructuradas,
  capacidades no disponibles, observación ausente, rango de seguidores con desconocidos, frescura
  en el límite, política de desconocidos y determinismo.
- `review-decision.test.ts`: compatibilidad decisión/razón, notas, validaciones.
- `profile-review.test.ts`: proyección e historial, transiciones, `DoNotContact` y su retirada,
  reconstrucción validada.
- `do-not-contact-policy.test.ts`: bloqueo de propuestas y validación de retirada.
- `contact-interaction.test.ts`: intentos independientes, cancelación única, conexión/conversación
  separadas, conexión manual, bloqueo por `DoNotContact`, cronología y errores.
- `profile-event.test.ts`: fábricas tipadas, payloads, timestamps, validaciones y puente legado.

La suite conserva las pruebas de integración/contrato SQLite existentes, que ejercitan el puente
legado.

## Decisiones pendientes de persistencia (Fase B)

Fuera de la Entrega 2; requieren casos de uso o proyecciones adicionales:

- tablas/proyecciones para observaciones, decisiones de revisión, asociaciones e interacciones de
  contacto a partir de los eventos ya persistidos;
- cómo guardar el historial de `ProfileReview` (el diseño aprobado prevé eventos + proyección sin
  tabla independiente inicial) y cómo reconstruir `DoNotContact` desde eventos;
- columnas/tipos para alias (`profile_aliases` actual no tiene `alias_type`) y asociaciones
  explícitas con evidencia;
- persistencia de `ContactInteraction` como intentos independientes, con su historial de estados e
  proyecciones de estado;
- actualización de proyecciones específicas desde payloads tipados; hoy solo el estado legado se
  proyecta desde eventos `legacy.profile-event`;
- normalización específica por plataforma en adaptadores de fuente, siempre respetando las reglas
  de identidad y alias de este documento.
