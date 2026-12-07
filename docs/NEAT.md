# Día a día (NEAT sin pasos) con el reloj

Revisión del 6 dic 2026, a raíz del sábado 5 de diciembre de Eulogio.

## Qué pasó el 5 de diciembre

| Dato | Valor |
|---|---|
| Zepp (app): actividad / reposo / pasos | 386 kcal / 2.134 kcal / 10.841 pasos, sin entreno |
| Salud recibió: «kcal activas» | **994,9 kcal**, un único registro de 00:00 a 00:00, sin app de origen |
| Salud recibió: registros de Zepp | 17 registros guardados por Zepp como «calorías totales» que suman **275 kcal** |
| Nuestras kcal de pasos | 339 kcal |
| Sugerencia antigua | 994,9 − 339 − 0 = 656 → recortado a 600 → «Muy activo» |

**De dónde sale cada cosa:**

- **Las 994,9 kcal son el total del día que calcula Health Connect.** HC Webhook, con «Contar una vez las apps que se solapan», pide a Health Connect el agregado de calorías activas. Health Connect suma lo de **todas** las apps que escriben «Calorías activas», según su prioridad. Por eso no trae app de origen.
- **Ese total no sigue a Zepp.** El 1 de diciembre fue *menor* que la suma de los registros de Zepp (149 frente a 182). Además, días con pasos casi iguales dan totales muy distintos: el 3 de diciembre, con 10.897 pasos, dio 471 kcal; el 5, con 10.841, dio 995. O escribe otra app (Google Fit, la app del móvil…) o Zepp escribe calorías activas que no coinciden con lo que muestra.
- **Pendiente:** comprobar en el móvil, en Health Connect → Calorías activas, qué apps escriben y en qué orden.
- **Los registros de Zepp no son totales.** Zepp los guarda como «calorías totales», pero son las kcal de actividad de cada rato: su ritmo queda por debajo del metabolismo basal, así que no pueden incluirlo. Suman 275 frente a las 386 que muestra la app; puede que falten ratos que Zepp no escribe en Health Connect.
- **No hay duplicados en nuestro lado.** Cada registro se guarda una vez, con su id, y el agregado del día es una sola fila.

**Histórico (29 nov – 6 dic):** Salud solo tiene kcal desde el 29 de noviembre, porque antes no llegaban.

| Día | Agregado HC | Registros de Zepp | Pasos |
|---|---|---|---|
| 29 nov | 797 | 725 (con entreno) | 2.695 |
| 30 nov | 233 | 128 | 4.510 |
| 1 dic | 149 | 182 | 7.394 |
| 2 dic | 1.219 | 1.105 (con entreno) | 7.822 |
| 3 dic | 471 | 279 | 10.897 |
| 4 dic | 453 | 179 | 7.413 |
| 5 dic | 995 | 275 | 10.841 |

El agregado no guarda una relación estable con los pasos. Afectaba a todos los días con reloj, no solo al 5. La sugerencia antigua se aplicaba sola al cerrar el día si no se elegía otra cosa.

**Confirmado (7 dic, capturas de Health Connect):** las «Calorías quemadas en actividad» del día 5 son registros del **móvil**
(«Redmi Note 14 Pro+ 5G»), cada 1–11 minutos, casi todo el día (p. ej. 22:16–22:27 · 34 kcal), además de muchos de 0,1 kcal.
No hay duplicados (cada rato sale una vez). Es la estimación del propio móvil por su movimiento: la del día 5 (995 kcal) es la
suma de esos registros. Zepp solo escribe «Calorías totales». Remedio: quitarle al móvil el permiso de escribir «Calorías
activas» en Health Connect (o fijar `neat_fuente` = `registros`, que usa solo lo de Zepp).

## Lo que dice la evidencia

- **Las kcal de los relojes de muñeca fallan mucho en valor absoluto.** Ninguna marca baja de un 30 % de error medio en gasto energético (revisión sistemática de JMIR 2022, 35060915). Incluso los aparatos recientes fallan un 10–40 % frente a la calorimetría (revisión de Frontiers in Digital Health 2026). El metaanálisis de BJSM 2020 (O'Driscoll y col.) encuentra errores grandes y muy distintos según la actividad.
- **Los pasos son mucho más fiables que las kcal en las mismas revisiones.**
- **El error de un mismo aparato es bastante sistemático.** Uno da de más y otro de menos, con un sesgo propio de cada marca y persona. Por eso sus kcal sirven para **comparar un día con otro de la misma persona**, no para dar un número absoluto.
- **El NEAT (lo que te mueves sin hacer ejercicio) cambia mucho entre personas**, hasta unas 2.000 kcal/día entre muy sedentarios y trabajos físicos (Levine). Pero la mayor parte de esa diferencia son pasos, y aquí los pasos se cuentan aparte. Lo que queda para el «día a día» (estar de pie, cargar, tareas, bailar) es mucho menos: 0–350 kcal en nuestros niveles. Pasar de unas 500 kcal es muy raro fuera de un trabajo físico.

## Método nuevo (`watch.neat_hint`)

1. **Fuentes.** Se guardan las kcal activas del reloj de cada día por fuente, **sin los entrenos**:
   - «registros»: registros con la app de origen, incluidos los de Zepp, que no son totales; se quitan los que caen en un entreno;
   - «agregado»: el total de Health Connect menos las kcal de los entrenos.
2. **Elección de la fuente.** Se usa la que mejor sigue a los pasos en los días anteriores. Si empatan, «registros». Se puede fijar con el ajuste `neat_fuente`.
3. **Relación de tu reloj con tus pasos.** Se calcula con tus días sin entreno ni cama de las últimas 6 semanas: *activas ≈ a + b·pasos*. El ajuste es robusto (Theil–Sen), para que un día raro no arrastre la recta. La dispersión se mide como MAD × 1,4826.
4. **Lo que se sale hoy.** El residuo de hoy, en kcal del reloj, es el movimiento que no son pasos.
5. **Paso a nuestra escala.** El residuo se multiplica por *nuestras kcal por paso / b*. Así se anula el sesgo de la marca: a Eulogio el reloj le da de más y a Raquel de menos, y a los dos se les compara contra sí mismos.
6. **Sugerencia.** Es tu día a día habitual (la mediana de lo que has elegido o aceptado en tus últimos 28 días cerrados) más el residuo escalado, con estos ajustes:
   - **Peso:** n / (n + 10) × (0,5 + 0,5·r). Cuenta más cuantos más días haya y mejor sigan las kcal a los pasos.
   - **Raro:** si hoy se sale más de 3 desviaciones, cuenta la mitad y se recorta a 3 desviaciones. En un día de fiesta se recorta a 4 y no se reduce a la mitad, porque bailar u horas de pie pueden ser reales.
   - **Límites:** entre 0 y 1,5 veces «Muy activo», redondeado a 10 kcal.
7. **Antes de tener historia** (menos de 8 días válidos): sugerencia = mitad lo habitual, mitad (reloj − nuestros pasos), con confianza «baja».

**Confianza:**

- **alta:** al menos 21 días, r ≥ 0,5 y el dato de hoy no se sale más de 2 desviaciones;
- **media:** al menos 10 días y no se sale más de 3 desviaciones;
- **baja:** el resto.

## El límite de 600 kcal

**Se quita.** Era arbitrario y se aplicaba al número bruto, que mezcla escalas (las kcal del reloj menos nuestras kcal de pasos).

**Ahora:** recorte robusto según tu propia dispersión, con el día de fiesta como excepción, y un tope de plausibilidad de 1,5 veces el nivel más alto (unas 525 kcal con factor 1). Un día por encima de eso casi seguro es un fallo del dato, y si fue real (mudanza…) se elige a mano.

## Con la calibración

- **El nivel absoluto del día a día lo fija la calibración con el peso** (`neat_factor`, que escala todos los niveles). El reloj solo mueve cada día arriba o abajo respecto a lo habitual.
- **Así nada cuenta dos veces.** Los pasos y los entrenos se quitan antes, en las unidades del propio reloj. La base es lo que has ido eligiendo, y la calibración corrige el conjunto.

## Corregirlo a mano

- **Al cerrar el día**, el desplegable ofrece «Sugerido · X kcal» y los niveles. «¿De dónde sale?» enseña todos los números.
- **Lo que elijas manda.**
- **Al cerrar se guarda en `days.neat_hint`** lo que se sugirió, para poder comparar luego lo sugerido con lo elegido.
- **Los días ya cerrados no se tocan.**

## Pendiente

- Comprobar en el móvil quién escribe «Calorías activas» en Health Connect. Si es otra app además de Zepp, quitarle el permiso o bajarla de prioridad.
- **Segunda señal posible: minutos con pulso alto sin pasos ni entreno** (método de pulso con punto de inflexión, *flex-HR*). Es más trabajo y conviene calibrarlo por persona. Se puede añadir como apoyo si con el método nuevo no basta.
