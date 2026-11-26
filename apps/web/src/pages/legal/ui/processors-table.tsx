import { useTranslation } from "react-i18next";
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

export function ProcessorsTable({ processors }: { processors: ProcessorDto[] }) {
  const { t } = useTranslation();
  const notProvided = t("legal:pages.processors.not_provided");
  return (
    <section className="mt-8">
      <h2 id="sous-traitants" className="mb-2 text-base font-semibold text-slate-900">
        {t("legal:pages.processors.heading")}
      </h2>
      <p className="mb-4 text-sm text-slate-600">{t("legal:pages.processors.intro")}</p>
      {processors.length === 0 ? (
        <p className="text-sm text-slate-500">{t("legal:pages.processors.none")}</p>
      ) : (
        <TableContainer className="overflow-x-auto">
          <Table aria-labelledby="sous-traitants">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t("legal:pages.processors.col_processor")}</TableHead>
                <TableHead scope="col">{t("legal:pages.processors.col_role")}</TableHead>
                <TableHead scope="col">{t("legal:pages.processors.col_country")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {processors.map((processor) => (
                <TableRow key={processor.key}>
                  <TableCell>{processor.name ?? notProvided}</TableCell>
                  <TableCell>{processor.role ?? notProvided}</TableCell>
                  <TableCell>{processor.country ?? notProvided}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </section>
  );
}
