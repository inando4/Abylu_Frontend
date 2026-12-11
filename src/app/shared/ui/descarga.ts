/** Descarga un Blob con el nombre indicado (enlace temporal, como hacía cada pantalla). */
export function guardarBlob(blob: Blob, nombre: string): void {
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  a.click();
  window.URL.revokeObjectURL(url);
}
