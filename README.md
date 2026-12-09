# Better Lyrics para Kino

Plugin de letras para el reproductor de musica de [Kino](https://github.com/kinotvapp/kino-light), respaldado por la
[API de Better Lyrics](https://docs.betterlyrics.org/).

## Requisitos

- Kino 0.9.81 o posterior. La capacidad `lyrics` (`apiVersion` 19) ya fue lanzada; la documentacion oficial puede estar
  desactualizada.
- Conexion a internet.

## Que hace

- Busca la letra por titulo, artista, album y duracion.
- Usa primero TTML de Better Lyrics, luego Kugou (LRC) y por ultimo QQ (QRC).
- Convierte las letras con tiempos por palabra o silaba a lineas sincronizadas, porque Kino solo muestra letras
  sincronizadas por linea.
- Devuelve una etiqueta que indica la fuente: `Better Lyrics`, `Better Lyrics (Kugou)` o `Better Lyrics (QQ)`.

## Instalacion

Cuando el repositorio este publicado, pega su direccion en Kino: **Ajustes > Plugins > Instalar desde repositorio**.
El repositorio debe ser publico y tener el topic `kino-plugin`.

Para probarlo desde una copia local:

```powershell
npm install
npm test
npm run validate
```

## Clave de API

La clave es opcional. Las canciones que ya estan en cache no la necesitan. Las busquedas nuevas pueden responder
`401` sin clave, y Better Lyrics no esta emitiendo claves nuevas actualmente. Si tienes una, escribela en los ajustes
del plugin. Solo se envia al endpoint principal `/getLyrics`; Kugou y QQ no usan clave.

## Privacidad

El plugin envia el titulo, el artista, el album, la duracion y, si existe, el id de YouTube a
`api.betterlyrics.org`. No envia la direccion del audio ni datos de la cuenta. La clave, si la configuras, se guarda
como ajuste de Kino y se envia solo al endpoint principal.

## Creditos

Los datos vienen de [Better Lyrics](https://better-lyrics.boidu.dev/) y sus proveedores. Este plugin no esta afiliado
a Better Lyrics, Kugou ni QQ. Las letras pertenecen a sus autores y titulares de derechos.

El SDK de Kino incluido en `sdk/` es Apache-2.0; su licencia y aviso estan en esa carpeta. El codigo del plugin es MIT.
