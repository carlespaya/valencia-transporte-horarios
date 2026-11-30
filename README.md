# Horarios de Valencia Transporte

Cada día, una tarea de GitHub Actions descarga los horarios abiertos de **EMT València** y
**Metrovalencia** (Mobility Database), los convierte al formato de la app, los revisa y, si han
cambiado, los publica en la versión `horarios` de este repositorio:

- `horarios.json`: hasta qué fecha llega cada red, su versión y los avisos de la revisión.
- `emt.json.gz`, `metro.json.gz`: los horarios comprimidos (unos 200 KB en total).

Si la revisión encuentra algo raro (una línea sin viajes, una línea que desaparece, muchos menos
viajes que antes, datos que caducan), abre una incidencia. Las líneas que llegan vacías conservan los
horarios anteriores mientras sigan vigentes.

Datos: EMT València (CC BY 4.0) y Metrovalencia (FGV), vía Mobility Database. Proyecto no oficial.
