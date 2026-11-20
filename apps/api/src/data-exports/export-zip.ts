import { once } from "node:events";
import { PassThrough } from "node:stream";
import { Zip, ZipDeflate, strToU8 } from "fflate";

// ZIP en flux : fflate pousse les morceaux compressés dans un PassThrough que le stockage consomme au fur et
// à mesure. Les lignes sont écrites par lots et l'écriture attend le vidage du flux (contre-pression), si bien
// que la mémoire ne grandit pas avec la taille des données de l'org.

export interface ZipStream {
  zip: Zip;
  output: PassThrough;
}

export function createZipStream(): ZipStream {
  const output = new PassThrough();
  const zip = new Zip((error, chunk, isFinal) => {
    if (error) {
      output.destroy(error);
      return;
    }
    output.write(chunk);
    if (isFinal) output.end();
  });
  return { zip, output };
}

async function waitForDrain(output: PassThrough): Promise<void> {
  if (output.destroyed) throw new Error("export output closed");
  if (output.writableNeedDrain) await once(output, "drain");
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
