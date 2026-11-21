import { PassThrough } from "node:stream";
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from "fflate";

// ZIP en flux : fflate pousse les morceaux compressés dans un PassThrough que le stockage consomme au fur et
// à mesure. Les lignes sont écrites par lots et l'écriture attend le vidage du flux (contre-pression), si bien
// que la mémoire ne grandit pas avec la taille des données de l'org.

export interface ZipStream {
  zip: Zip;
  output: PassThrough;
}

export function createZipStream(): ZipStream {
  const output = new PassThrough();
  // Une erreur de flux ne doit jamais sortir en « error » non écouté : elle remonte par waitForDrain.
  output.on("error", () => undefined);
  const zip = new Zip((error, chunk, isFinal) => {
    if (output.destroyed || output.writableEnded) return;
    if (error) {
      output.destroy(error);
      return;
    }
    output.write(chunk);
    if (isFinal) output.end();
  });
  return { zip, output };
}

/**
 * Échec de la génération ou délai dépassé : le flux est détruit avec l'erreur. Le consommateur voit une erreur, jamais une fin
 * propre, donc aucun ZIP tronqué ne peut être enregistré comme une archive complète.
 */
export function failZip(stream: ZipStream, error: Error): void {
  stream.zip.terminate();
  stream.output.destroy(error);
}

// Attend le vidage du flux ; rejette si le flux est fermé (envoi en échec) pour ne jamais bloquer la génération.
function waitForDrain(output: PassThrough): Promise<void> {
  if (output.destroyed) return Promise.reject(new Error("export output closed"));
  if (!output.writableNeedDrain) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      output.off("drain", onDrain);
      output.off("close", onClose);
    };
    const onDrain = (): void => {
      cleanup();
      resolve();
    };
    const onClose = (): void => {
      cleanup();
      reject(new Error("export output closed"));
    };
    output.once("drain", onDrain);
    output.once("close", onClose);
  });
}

async function writeEntry(stream: ZipStream, name: string, chunks: AsyncIterable<string>): Promise<void> {
  const file = new ZipDeflate(name);
  stream.zip.add(file);
  for await (const chunk of chunks) {
    file.push(strToU8(chunk), false);
    await waitForDrain(stream.output);
  }
  file.push(new Uint8Array(0), true);
  await waitForDrain(stream.output);
}

/** Écrit `name` comme un tableau JSON dont les lignes arrivent par lots ; un tableau sans ligne vaut `[]`. */
export async function addJsonArrayEntry(
  stream: ZipStream,
  name: string,
  batches: AsyncIterable<readonly unknown[]>,
): Promise<void> {
  async function* chunks(): AsyncGenerator<string> {
    let isFirstRow = true;
    yield "[";
    for await (const batch of batches) {
      if (batch.length === 0) continue;
      const serialized = batch.map((row) => JSON.stringify(row)).join(",\n");
      yield `${isFirstRow ? "\n" : ",\n"}${serialized}`;
      isFirstRow = false;
    }
    yield isFirstRow ? "]" : "\n]";
  }
  await writeEntry(stream, name, chunks());
}

// Tranche poussée entre deux attentes de vidage : la contre-pression joue même pour un gros fichier.
const BINARY_SLICE_BYTES = 64 * 1024;

/**
 * Écrit `name` comme un fichier binaire déjà entièrement en mémoire (PDF, fichier du portail). Stocké sans
 * compression (ces formats sont déjà compressés). L'appelant détient tous les octets AVANT l'appel : une entrée
 * ouverte ne peut plus être retirée de l'archive, donc aucune lecture ne doit échouer en cours d'entrée.
 */
export async function addBinaryEntry(stream: ZipStream, name: string, content: Uint8Array): Promise<void> {
  const file = new ZipPassThrough(name);
  stream.zip.add(file);
  for (let offset = 0; offset < content.length; offset += BINARY_SLICE_BYTES) {
    file.push(content.subarray(offset, offset + BINARY_SLICE_BYTES), false);
    await waitForDrain(stream.output);
  }
  file.push(new Uint8Array(0), true);
  await waitForDrain(stream.output);
}

/** Écrit `name` comme un objet JSON unique. */
export async function addJsonValueEntry(stream: ZipStream, name: string, value: unknown): Promise<void> {
  async function* chunks(): AsyncGenerator<string> {
    yield JSON.stringify(value, null, 2);
  }
  await writeEntry(stream, name, chunks());
}

export function endZip(stream: ZipStream): void {
  stream.zip.end();
}
