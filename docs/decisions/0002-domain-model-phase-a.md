# ADR 0002: Modelo de dominio de la Fase A

- **Estado:** Aceptado
- **Fecha:** 2026-12-20

## Contexto

La base inicial solo modelaba perfiles con una identidad principal, un estado legado que mezclaba
revisión y contacto y un evento de texto libre. Antes de construir fuentes, persistencia nueva o
casos de uso se necesita un dominio puro que exprese las reglas de negocio: cuentas de una
plataforma, alias históricos, asociaciones explícitas, observaciones con campos desconocidos o no
soportados, filtros de tres valores, revisión humana con `DoNotContact` e intentos manuales de
contacto independientes.

La Fase A no debía modificar el esquema SQLite, ni Infrastructure, Presentation o Bootstrap, ni
implementar conectores, automatización o CLI.

## Decisiones

### 1. `Profile` es una cuenta de una plataforma, no una persona

Se mantiene una identidad canónica por perfil: ID externo estable primero y URL canónica HTTP(S)
segura como alternativa. Los usernames se modelan exclusivamente como `ProfileAlias` histórico
(`Username`, `LegacyUsername`, `OtherIdentifier`) con plataforma, fuente y fecha. `Profile` rechaza
alias de otra plataforma y no fusiona identidades.

Las relaciones entre cuentas de plataformas distintas se expresan con `ProfileAssociation`, una
entidad explícita que exige plataformas diferentes, evidencia (`OfficialCrossLink`,
`VerifiedOwnership` o `ManualConfirmation`), referencia, confirmador y fecha. No existe una
fábrica de asociaciones automáticas o inferidas.

**Alternativas descartadas:** usar el username como identidad canónica (frágil ante cambios y
ambiguo entre plataformas); fusionar automáticamente cuentas por coincidencias de nombre o datos
(riesgo de falsos positivos y de mezclar personas); incluir asociaciones dentro de `Profile`
(acoplaría dos agregados y facilitaría fusiones implícitas).

### 2. Revisión independiente del contacto

La revisión usa `ReviewStatus` (`PendingReview`, `Approved`, `Rejected`, `DoNotContact`) y se
modela con `ReviewDecision` (decisión inmutable, razón estructurada, nota opcional, autor, fecha y
procedencia) y `ProfileReview` (historial + proyección de la decisión más reciente). Las
decisiones deben pertenecer al mismo perfil, ser cronológicas y cambiar el estado; cada estado
tiene razones compatibles.

`DoNotContact` solo puede retirarse con una decisión explícita a `PendingReview` y razón
`RemoveDoNotContact`. La política `DoNotContactPolicy` concentra el bloqueo de nuevas propuestas
salientes y la validación de la retirada. El contacto no modifica el estado de revisión y la
revisión no crea interacciones de contacto.

**Alternativas descartadas:** mantener el estado único `ProfileStatus` que mezcla revisión y
contacto (impide representar una conexión con revisión `Rejected` o una revisión `Approved` sin
contacto); representar `DoNotContact` como un booleano sin motivo (no exige acción/motivo expresa
ni deja historial); permitir que cualquier decisión sustituya a `DoNotContact` (facilita
reactivaciones accidentales).

### 3. Cada intento manual de contacto es una entidad independiente

`ContactInteraction` es una entidad separada de `Profile`, con `type`
(`OutboundRequest`/`ManualConnection`), `status`
(`RequestPending`/`RequestCancelled`/`ConnectionEstablished`/`ConversationStarted`) e historial de
cambios. Reglas:

- solo `RequestPending` puede cancelarse; `RequestCancelled` es terminal y no se reabre;
- las transiciones no generan automáticamente otro intento; un intento nuevo exige crear otra
  interacción con otro `id`;
- `startOutboundRequest` aplica `DoNotContactPolicy`; una conexión manual existente se registra
  directamente en `ConnectionEstablished` sin simular una propuesta saliente;
- `ConnectionEstablished` y `ConversationStarted` son pasos y eventos distintos; la conversación
  solo puede iniciarse tras la conexión;
- los timestamps son cronológicamente no decrecientes.

**Alternativas descartadas:** incrustar el estado de contacto en `Profile` (acopla ciclos de vida
y pierde la independencia de intentos); permitir reabrir una solicitud cancelada (impide auditar
la cancelación como hecho terminal); usar un único evento “contacto realizado” (confunde conexión
con conversación).

### 4. Observaciones con disponibilidad explícita y filtros puros de tres valores

`ProfileObservation` representa solo campos públicos o de fuente autorizada (ubicación declarada,
seguidores, tipo de cuenta, categorías y lenguajes). Cada campo es un `ObservedField<T>` con
`availability`: `available` (valor validado), `unknown` (no conocido) o `unavailable` (la
plataforma/fuente no lo ofrece). Un seguidor desconocido no es `0`.

`DiscoveryCriteria` es un value object normalizado y opcional. `evaluateDiscoveryCriteria` es una
función pura y determinista que recibe `evaluatedAt`, devuelve `MATCH`/`NO_MATCH`/`UNKNOWN` por
criterio y en conjunto, y razones estructuradas `{ code, criterion, field }`. `NO_MATCH` conocido
domina a `UNKNOWN`; los desconocidos nunca producen coincidencia confirmada ni se convierten en
cero. `UnknownValuesPolicy` (`SeparateReview`/`Exclude`) solo decide la disposición de los
`UNKNOWN`, manteniendo el estado de tres valores y clasificando a los desconocidos aparte.

**Alternativas descartadas:** usar valores por defecto (`0`, lista vacía) para campos ausentes
(produce falsos negativos/matches); modelar filtros con booleanos (pierde la distinción
desconocido/no coincide); asumir que todas las plataformas tienen los mismos campos (sesga la
evaluación); leer el reloj dentro del dominio (dificulta pruebas deterministas).

### 5. Eventos tipados discriminados y puente legado sin tocar SQLite

`ProfileEvent` es una unión discriminada por `type` con payloads específicos y fábricas que
validan identidad, clave idempotente, timestamps y coherencia con la entidad de origen. Los
eventos son inmutables (`Object.freeze`) y no contienen credenciales ni contenido completo de
publicaciones. Se incluyen eventos de registro, alias, asociación, observación, decisión de
revisión y cada estado de interacción de contacto.

Para no modificar Infrastructure/Application ni el esquema SQLite en esta fase:

- `ProfileStatus` y el campo legado `Profile.status` se conservan marcados como legados;
- `Profile.create` sigue aceptando la forma antigua;
- `ProfileEvent` mantiene el objeto runtime con `ProfileEvent.create` como fábrica legada
  (`legacy.profile-event` + `statusAfter`) usada por el adaptador SQLite y sus pruebas de
  contrato/integración;
- los eventos tipados nuevos no llevan `statusAfter`; el adaptador actual no persiste sus
  payloads.

**Alternativas descartadas:** modificar el esquema/adaptador SQLite en Fase A (fuera de alcance y
sin casos de uso que lo justifiquen); reemplazar `ProfileEvent` por una unión sin valor runtime
(rompería el import de Infrastructure con `verbatimModuleSyntax`); mantener `type: string` libre
(impide exhaustividad y validación de payloads).

### 6. Validación estricta y errores específicos

Los value objects y entidades validan entradas en su frontera y lanzan errores de dominio
específicos con código. Se prohíbe `any` y se mantiene TypeScript estricto
(`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`,
`useUnknownInCatchVariables`, `verbatimModuleSyntax`). El dominio solo depende de módulos del
dominio.

## Consecuencias

- La Fase A añade entidades, value objects, servicios puros, enums y errores en `src/domain`, con
  pruebas unitarias exhaustivas sin red ni SQLite.
- `Profile.status` y `statusAfter` permanecen temporalmente en la superficie del dominio como
  puente legado; están documentados como obsoletos y no deben usarse en reglas nuevas.
- El adaptador SQLite actual puede seguir guardando eventos legados, pero no persiste los eventos
  tipados ni las nuevas entidades. `DoNotContact` no cabe en el `CHECK` de la migración `001`.
- La Fase B deberá diseñar migraciones y adaptadores para observaciones, revisión, asociaciones,
  alias tipados, interacciones de contacto y serialización/reconstrucción de eventos tipados.
- Las reglas de plataforma específicas (normalización de URLs/usuarios) quedan para los
  adaptadores de fuente, que deberán respetar la precedencia de identidad y el tratamiento de
  usernames como alias.

## Fuera de alcance

Persistencia nueva, migraciones, casos de uso, CLI, fuentes externas, descubrimiento real,
reconocimiento facial, inferencia de ubicación física, contenido completo de publicaciones y
automatización de cuentas.
