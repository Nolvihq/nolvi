import type { ProcessorDto } from "@kessel/shared";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";

// Sous-traitants de l'instance (D-24, RGPD-05) : une ligne par service réellement configuré, fournie
// par l'API. Aucune promesse sur ce qui n'est pas dans la configuration : valeur absente = « Non renseigné ».

const NOT_PROVIDED = "Non renseigné";

export function ProcessorsTable({ processors }: { processors: ProcessorDto[] }) {
  return (
    <section className="mt-8">
      <h2 id="sous-traitants" className="mb-2 text-base font-semibold text-slate-900">
        Sous-traitants
      </h2>
      <p className="mb-4 text-sm text-slate-600">
        Cette liste reflète la configuration actuelle de l'instance.
      </p>
      {processors.length === 0 ? (
        <p className="text-sm text-slate-500">Aucun sous-traitant déclaré.</p>
      ) : (
        <TableContainer className="overflow-x-auto">
          <Table aria-labelledby="sous-traitants">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Sous-traitant</TableHead>
                <TableHead scope="col">Rôle</TableHead>
                <TableHead scope="col">Pays</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {processors.map((processor) => (
                <TableRow key={processor.key}>
                  <TableCell>{processor.name ?? NOT_PROVIDED}</TableCell>
                  <TableCell>{processor.role ?? NOT_PROVIDED}</TableCell>
                  <TableCell>{processor.country ?? NOT_PROVIDED}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </section>
  );
}
