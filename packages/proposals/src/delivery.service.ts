import { createHash } from "node:crypto";
import { ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { basePrisma, forOrg } from "@nolvi/db";
import { buildBudgetSnapshot, computeVatTotals } from "@nolvi/shared";
import type { VatTotalsDto } from "@nolvi/shared";
import { PdfService } from "./pdf.service";
import { SigningService } from "./signing.service";
import { StorageService } from "./storage.service";
import { grandTotal, lineTotal, ttcTotal } from "./money";
import { buildOutcomeContext } from "./outcome-context";
import { generateShareToken, hashToken } from "./token";

// DeliveryService — envoi (token), lecture publique par hash, PDF non signé public, tracking events
// (@nolvi/proposals, type:domain scope:proposals). DELIV-01 (lien client) + DELIV-02 (tracking).
//
// FRONTIÈRES (FOUND-05) : consomme @nolvi/db. Deux chemins d'accès DISTINCTS et VOLONTAIRES :
//   - Dashboard authentifié (sendProposal, listEvents) : forOrg(orgId) UNIQUEMENT (scoping tenant,
//     IDOR cross-org -> 404), exactement comme ProposalsService.
//   - Public token-gated (getByToken, renderPdfByToken) : basePrisma.proposal.findUnique({ where:
//     { shareTokenHash } }) — JAMAIS forOrg (le public n'a pas de session/orgId), JAMAIS findMany
//     (anti-énumération T-5-enum). Le scoping vient du fait que le hash @unique résout EXACTEMENT
//     une proposition ; un token aléatoire -> findUnique null -> 404 indifférencié.
//
// SÉCURITÉ TOKEN (T-5-token) : sendProposal génère le token EN CLAIR (renvoyé une seule fois au
// sender pour l'URL), ne persiste QUE son hashToken(...) dans shareTokenHash. Le token brut n'est
// jamais loggé ni stocké. ProposalEvent/Signature sont HORS de SCOPED_MODELS (scopés-via-parent) :
// pour le tracking on accède toujours via la Proposal (forOrg côté dashboard, par hash côté public).

type DecimalLike = { toString(): string };

type PublicQuoteLineRow = {
  id: string;
  description: string;
  quantity: DecimalLike;
  unitPrice: DecimalLike;
  position: number;
  vatRate: DecimalLike;
};

type ResolvedProposalRow = {
  id: string;
  orgId: string;
  dealId: string;
  title: string;
  bodyJson: unknown;
  status: string;
  lines: PublicQuoteLineRow[];
};

// DTO public minimal : strictement le nécessaire pour l'affichage lecture seule + signature.
// AUCUN champ sensible exploitable (pas de orgId/dealId bruts -> anti-énumération cross-tenant).
export interface PublicProposalDto {
  title: string;
  bodyJson: unknown;
  lines: {
    id: string;
    description: string;
    quantity: string;
    unitPrice: string;
    lineTotal: string;
    position: number;
    vatRate: string;
  }[];
  grandTotal: string;
  vatTotals: VatTotalsDto; // TVA calculée serveur (TVA-02/03/04)
  orgName: string;
  // Langue de l'organisation (defaultLocale) : la page publique s'ouvre dans cette langue (I18N-01, Q3).
  locale: "fr" | "en";
  status: string;
  // Empreinte du contenu affiché, à renvoyer avec la signature : le client signe ce qu'il a lu.
  contentHash: string;
}

// Normalise Organization.defaultLocale vers les deux langues prises en charge : une balise en* donne en, le reste fr.
function toPublicLocale(value: string | null | undefined): "fr" | "en" {
  return value && /^en(-|$)/i.test(value) ? "en" : "fr";
}

export interface ProposalEventDto {
  id: string;
  type: string;
  occurredAt: string;
  meta: unknown;
}

export interface SendProposalResult {
  // Token EN CLAIR — renvoyé UNE SEULE fois au sender (mis dans l'URL /p/:token côté controller).
  // Sur re-send d'une proposition déjà envoyée, le token clair est inconnu (seul le hash est stocké) :
  // `token` est alors null et le sender re-copie le lien existant via l'UI.
  token: string | null;
  status: string;
}

// Entrées de signature (DTO public validé au boundary + identité signataire).
export interface SignProposalInput {
  signerName: string;
  signerEmail: string;
  contentHash: string;
}

// Résultat d'une signature : confirmation minimale renvoyée au client public (pas de PII serveur,
// pas de clé MinIO ni d'orgId/dealId bruts). `alreadySigned` distingue le cas idempotent.
// Les champs optionnels (proposalId, projectId, grandTotal, ttcTotal, depositPercent, orgId) sont renseignés UNIQUEMENT
// sur first-sign (alreadySigned === false) pour permettre à l'orchestrateur apps/api de créer
// le PaymentIntent APRÈS la transaction — sans jamais importer @nolvi/payments ici (FOUND-05).
export interface SignProposalResult {
  signerName: string;
  signedAt: string;
  status: string;
  alreadySigned: boolean;
  proposalId?: string;
  // Données acompte (first-sign uniquement — absentes si alreadySigned=true ou depositPercent=null)
  projectId?: string;
  grandTotal?: string; // Total HT du devis (affiché) — NE SERT PAS à l'acompte
  ttcTotal?: string; // Total TTC du devis — base de l'acompte (WR-01)
  depositPercent?: number;
  orgId?: string;
}

const PUBLIC_INCLUDE_LINES = { lines: { orderBy: { position: "asc" } } } as const;

@Injectable()
export class DeliveryService {
  private readonly logger = new Logger(DeliveryService.name);

  constructor(
    @Inject(PdfService) private readonly pdf: PdfService,
    @Inject(SigningService) private readonly signing: SigningService,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  // === Envoi (DELIV-01) — authentifié, forOrg ===

  // sendProposal : génère le token, stocke son hash, passe la proposition à SENT + sentAt, crée un
  // ProposalEvent SENT. IDEMPOTENT : une proposition déjà SENT/SIGNED ne régénère PAS le token (le
  // lien existant reste valide) — renvoie son statut courant sans token clair. IDOR : une proposition
  // d'une autre org est invisible sous forOrg -> 404.
  async sendProposal(orgId: string, id: string): Promise<SendProposalResult> {
    const existing = (await forOrg(orgId).proposal.findUnique({
      where: { id },
    })) as { id: string; status: string } | null;
    if (!existing) {
      throw new NotFoundException({
        message: "Proposition introuvable dans l'organisation.",
        i18nKey: "domain.proposals.not_found",
      });
    }

    // Re-send sur une proposition déjà envoyée/signée : ne pas régénérer le token (idempotent).
    if (existing.status !== "DRAFT") {
      return { token: null, status: existing.status };
    }

    const token = generateShareToken();
    const sent = await forOrg(orgId).$transaction(async (tx) => {
      // Garde « lignes à vérifier » : un prix signalé hors grille ne part pas chez le client tant que
      // l'utilisateur ne l'a pas confirmé ou corrigé (PATCH de la ligne). Lue dans la même transaction que
      // l'envoi ; QuoteLine n'a pas d'orgId, la proposition de l'org est déjà prouvée par la lecture scopée.
      const pending = await tx.quoteLine.count({ where: { proposalId: id, needsReview: true } });
      if (pending > 0) throw linesNeedReview(pending);
      const written = await tx.proposal.updateMany({
        // La condition sur les lignes est dans l'écriture : un PATCH qui remet une ligne à vérifier entre le
        // comptage et l'envoi ne laisse pas partir le devis.
        where: { id, status: "DRAFT", lines: { none: { needsReview: true } } } as never,
        data: { shareTokenHash: hashToken(token), status: "SENT", sentAt: new Date() } as never,
      });
      if (written.count === 0) {
        const flagged = await tx.quoteLine.count({ where: { proposalId: id, needsReview: true } });
        if (flagged > 0) throw linesNeedReview(flagged);
        return false;
      }
      // ProposalEvent hors SCOPED_MODELS : la proposition scopée et verrouillée ci-dessus prouve l'org.
      await tx.proposalEvent.create({ data: { proposalId: id, type: "SENT" } as never });
      return true;
    });
    // Envoi concurrent : l'autre requête a déjà produit le lien.
    if (!sent) return { token: null, status: "SENT" };

    return { token, status: "SENT" };
  }

  // reopenProposal : une proposition envoyée redevient un brouillon et son lien public ne résout plus rien.
  // La condition de statut est dans l'écriture : une proposition signée entre-temps n'est jamais rouverte.
  async reopenProposal(orgId: string, id: string): Promise<{ status: string }> {
    const existing = await forOrg(orgId).proposal.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException({
        message: "Proposition introuvable dans l'organisation.",
        i18nKey: "domain.proposals.not_found",
      });
    }
    const reopened = await forOrg(orgId).proposal.updateMany({
      where: { id, status: "SENT" } as never,
      data: { status: "DRAFT", shareTokenHash: null, sentAt: null } as never,
    });
    if (reopened.count === 0) {
      throw new ConflictException({
        message: "Seule une proposition envoyée et non signée peut être rouverte.",
        i18nKey: "domain.proposals.only_sent_reopenable",
      });
    }
    return { status: "DRAFT" };
  }

  // listEvents : timeline dashboard (DELIV-02), authentifié forOrg. Accès médié par la Proposal
  // forOrg-scopée (ProposalEvent hors SCOPED_MODELS) -> une proposition cross-org est invisible -> 404.
  async listEvents(orgId: string, id: string): Promise<ProposalEventDto[]> {
    const proposal = (await forOrg(orgId).proposal.findUnique({
      where: { id },
      include: { events: { orderBy: { occurredAt: "asc" } } } as never,
    })) as { events: { id: string; type: string; occurredAt: Date; meta: unknown }[] } | null;
    if (!proposal) {
      throw new NotFoundException({
        message: "Proposition introuvable dans l'organisation.",
        i18nKey: "domain.proposals.not_found",
      });
    }
    return proposal.events.map((e) => ({
      id: e.id,
      type: e.type,
      occurredAt: e.occurredAt.toISOString(),
      meta: e.meta ?? null,
    }));
  }

  // === Public token-gated (DELIV-01/02) — basePrisma findUnique par hash, jamais forOrg/findMany ===

  // Résolution STRICTE par hash : un seul findUnique sur l'index @unique. null si le token n'existe
  // pas. Partagé par getByToken et renderPdfByToken (DRY) — une seule source de scoping public.
  private async resolveByToken(token: string): Promise<ResolvedProposalRow | null> {
    const row = await basePrisma.proposal.findUnique({
      where: { shareTokenHash: hashToken(token) },
      include: PUBLIC_INCLUDE_LINES as never,
    });
    return (row as unknown as ResolvedProposalRow) ?? null;
  }

  // buildRenderInput — bloc partagé (DRY, code-review 2026-06-26) : trie + mappe les lignes,
  // résout le nom + régime TVA de l'org (basePrisma, orgId jamais exposé au client) et calcule
  // les totaux TVA + grand total. Utilisé par getByToken, renderPdfByToken et signProposal
  // (rendu strictement identique — évite la divergence des 3 copies précédentes).
  private async buildRenderInput(row: ResolvedProposalRow) {
    const lines = [...row.lines]
      .sort((a, b) => a.position - b.position)
      .map((l) => {
        const quantity = l.quantity.toString();
        const unitPrice = l.unitPrice.toString();
        return {
          id: l.id,
          description: l.description,
          quantity,
          unitPrice,
          lineTotal: lineTotal(quantity, unitPrice),
          position: l.position,
          vatRate: l.vatRate.toString(),
        };
      });

    const org = (await basePrisma.organization.findUnique({
      where: { id: row.orgId },
      select: { name: true, vatRegime: true, defaultLocale: true } as never,
    })) as { name: string; vatRegime: string; defaultLocale: string } | null;

    const vatRegime = (org?.vatRegime ?? "NORMAL") as "FRANCHISE" | "NORMAL" | "INTRACOM";
    const vatTotals = computeVatTotals(
      lines.map((l) => ({ unitPrice: l.unitPrice, quantity: l.quantity, vatRate: Number(l.vatRate) })),
      vatRegime,
    );
    const grand = grandTotal(
      lines.map((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice, vatRate: l.vatRate })),
      vatRegime,
    );

    const orgName = org?.name ?? "";
    return {
      lines,
      orgName,
      locale: toPublicLocale(org?.defaultLocale),
      vatRegime,
      vatTotals,
      grandTotal: grand,
      contentHash: hashContent({
        title: row.title,
        bodyJson: row.bodyJson,
        // Deux lignes peuvent partager une position : l'id départage, pour une empreinte stable.
        lines: [...lines].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id)),
        vatTotals,
        grandTotal: grand,
        orgName,
      }),
    };
  }

  // getByToken : rendu lecture seule public. Renvoie un DTO public minimal (corps + devis + total +
  // nom d'org + statut). null -> le controller renvoie 404. AUCUN orgId/dealId brut exposé.
  async getByToken(token: string): Promise<PublicProposalDto | null> {
    const row = await this.resolveByToken(token);
    if (!row) return null;

    const { lines, orgName, locale, vatTotals, grandTotal: grand, contentHash } = await this.buildRenderInput(row);

    return {
      title: row.title,
      bodyJson: row.bodyJson,
      lines,
      grandTotal: grand,
      vatTotals,
      orgName,
      locale,
      status: row.status,
      contentHash,
    };
  }

  // renderPdfByToken : PDF NON signé public (bouton "Télécharger le PDF"). Résolu par hash uniquement
  // (jamais forOrg/findMany), généré on-the-fly par PdfService (Phase 3) — jamais stocké. null -> 404.
  async renderPdfByToken(token: string): Promise<Buffer | null> {
    const row = await this.resolveByToken(token);
    if (!row) return null;
    // Proposition signée : le document de référence est le PDF signé stocké, jamais un nouveau rendu.
    if (row.status === "SIGNED") return this.getSignedPdfByToken(token);

    return this.renderPdf(row, await this.buildRenderInput(row));
  }

  // recordEvent : enregistre un ProposalEvent pour une proposition résolue par TOKEN (chemin public).
  // OPENED est émis UNE SEULE fois (vérifie l'absence d'un OPENED antérieur) ; VIEWED peut être multiple.
  // meta = ip tronquée (/24) ou null (RGPD T-5-privacy). Token invalide -> 404 (pas de leak).
  async recordEvent(
    token: string,
    type: "OPENED" | "VIEWED",
    meta?: { ip?: string },
  ): Promise<void> {
    const row = await this.resolveByToken(token);
    if (!row) {
      throw new NotFoundException();
    }

    if (type === "OPENED") {
      // OPENED idempotent : ne pas créer un 2e OPENED si un existe déjà pour cette proposition.
      const prior = await basePrisma.proposalEvent.findFirst({
        where: { proposalId: row.id, type: "OPENED" },
      });
      if (prior) return;
    }

    const metaJson = buildEventMeta(meta);
    await basePrisma.proposalEvent.create({
      data: { proposalId: row.id, type, meta: metaJson as never } as never,
    });
  }

  // === Signature (DELIV-03/04) — public token-gated, atomique, idempotent ===

  // signProposal : génère le PDF (PdfService) -> signe en CMS détaché (SigningService, cert via env) ->
  // stocke sur MinIO (StorageService) AVANT la transaction ; puis UNE $transaction atomique :
  // Proposal SIGNED + signedAt + Signature record (auditTrail RGPD-borné) + deal WON.
  //
  // IDEMPOTENCE (T-5-idem) : garde `status === "SIGNED"` AVANT toute génération (no-op propre, ne mute
  // pas le deal, ne crée pas de 2e Signature). Le double-POST concurrent est intercepté DANS la
  // transaction par `where: { status: "SENT", shareTokenHash }` (P2025 -> no-op si déjà signée).
  //
  // CONTENU SIGNÉ = CONTENU LU : lignes et corps lus UNE fois (PDF, totaux, budget, tâches), empreinte comparée à
  // celle de la page (409 si différente). Une proposition envoyée n'est pas modifiable ; rouvrir efface le hash du lien,
  // donc la condition de la transaction suffit à garantir que le contenu lu est celui qui est signé.
  //
  // SÉCURITÉ : résolution par hash (jamais forOrg/findMany). Cert absent -> SigningCertNotConfiguredError
  // propagée (le controller -> 503). L'auditTrail ne contient QUE des champs whitelistés/tronqués.
  async signProposal(
    token: string,
    input: SignProposalInput,
    meta?: { ip?: string },
  ): Promise<SignProposalResult> {
    const shareTokenHash = hashToken(token);
    const proposal = (await basePrisma.proposal.findUnique({
      where: { shareTokenHash },
      include: {
        ...PUBLIC_INCLUDE_LINES,
        // Charger defaultDepositPercent de l'org pour le calcul effectif de l'acompte (PAY-01).
        // Fait partie du même findUnique pour éviter un aller-retour DB supplémentaire.
        org: { select: { defaultDepositPercent: true } },
      } as never,
    })) as
      | (ResolvedProposalRow & {
          signedAt: Date | null;
          depositPercent: number | null;
          org: { defaultDepositPercent: number };
        })
      | null;
    if (!proposal) {
      throw new NotFoundException();
    }

    // IDEMPOTENT : déjà signée -> no-op propre (pas de re-génération, pas de 2e mutation).
    if (proposal.status === "SIGNED") {
      return {
        signerName: input.signerName,
        signedAt: (proposal.signedAt ?? new Date()).toISOString(),
        status: "SIGNED",
        alreadySigned: true,
      };
    }

    if (proposal.status !== "SENT") {
      throw new NotFoundException();
    }

    const content = await this.buildRenderInput(proposal);
    if (content.contentHash !== input.contentHash) {
      throw contentChanged();
    }

    // Pourcentage d'acompte effectif : override par proposition, sinon défaut org (PAY-01).
    const effectiveDepositPercent = proposal.depositPercent ?? proposal.org.defaultDepositPercent;

    // 1. Générer le PDF À SIGNER (PdfService, données résolues par hash en interne — jamais exposées).
    const pdf = await this.renderPdf(proposal, content);

    // 2. Signer en CMS détaché (cert via env, SigningService). Cert absent -> erreur typée propagée.
    const { signedPdf, documentHash } = await this.signing.signWithConfiguredCert(pdf, {
      name: input.signerName,
      email: input.signerEmail,
    });

    // 3. Stocker le PDF signé sur MinIO AVANT la transaction (I/O externe hors $transaction Postgres).
    const signedPdfKey = await this.storage.putSignedPdf(proposal.id, signedPdf);

    // 4. auditTrail RGPD-borné : whitelist STRICTE (champs explicites, JAMAIS de spread d'un objet
    //    request). signedAt + ip tronquée /24 (ou null) + types d'event observés. Pas d'IP complète,
    //    pas d'User-Agent, pas de PII (miroir de ProposalEvent.meta).
    const signedAt = new Date();
    const priorEvents = (await basePrisma.proposalEvent.findMany({
      where: { proposalId: proposal.id },
      select: { type: true },
    })) as { type: string }[];
    const auditTrail = buildAuditTrail(signedAt, meta?.ip, priorEvents.map((e) => e.type));

    // 4b. Dériver le SNAPSHOT de contexte de l'issue WON AVANT la transaction (buildOutcomeContext PUR,
    //     aucune I/O), à partir des lignes rendues dans le PDF. Flywheel AI-01 : amount (grandTotal decimal
    //     exact) + comptes + longueur de corps — whitelist RGPD stricte.
    const { vatRegime } = content;
    const outcomeContext = buildOutcomeContext({ bodyJson: proposal.bodyJson ?? null }, proposal.lines, vatRegime);

    // 4c. Fallback titre projet (Pitfall 1 — le deal n'est pas chargé dans le findUnique initial).
    //     Charger le deal séparément AVANT la transaction pour le fallback `proposal.title || deal.title`.
    const deal = (await basePrisma.deal.findUnique({
      where: { id: proposal.dealId },
      select: { title: true },
    })) as { title: string } | null;

    // 4d. Totaux du devis figés AVANT la transaction (lignes rendues dans le PDF) :
    //     HT = grandTotal (affiché, règle facture D-GAP-01) ; TTC = ttcTotal (base de l'acompte ET du solde, WR-01).
    const quoteVatLines = proposal.lines.map((l) => ({
      quantity: l.quantity.toString(),
      unitPrice: l.unitPrice.toString(),
      vatRate: l.vatRate.toString(),
    }));
    const quoteGrandTotal = grandTotal(quoteVatLines, vatRegime);
    const quoteTtcTotal = ttcTotal(quoteVatLines, vatRegime);
    // Budget snapshot figé (buildBudgetSnapshot copie les valeurs en string primitives → immuable post-mutation
    // QuoteLines, PROJ-02 / Pitfall 4/5). Construit hors transaction : I/O pure, aucun lock Postgres.
    const budgetSnapshot = { ...buildBudgetSnapshot(proposal.lines, signedAt), ttcTotal: quoteTtcTotal };

    // 5. UNE $transaction atomique : Proposal SIGNED + Signature + deal WON + ProposalOutcome(WON).
    // La transaction retourne le projectId créé pour que l'orchestrateur apps/api puisse
    // créer le PaymentIntent APRÈS le commit — hors $transaction (FOUND-05 / PAY-01 resilience).
    let createdProjectId: string;
    try {
      const txResult = await basePrisma.$transaction(async (tx) => {
        await tx.proposal.update({
          // garde concurrente : signature simultanée, ou proposition rouverte (hash effacé ou remplacé) -> P2025.
          where: { id: proposal.id, status: "SENT", shareTokenHash } as never,
          data: { status: "SIGNED", signedAt } as never,
        });
        await tx.signature.create({
          data: {
            proposalId: proposal.id,
            signerName: input.signerName,
            signerEmail: input.signerEmail,
            documentHash,
            signedPdfKey,
            auditTrail: auditTrail as never,
          } as never,
        });
        await tx.deal.update({
          where: { id: proposal.dealId },
          data: { status: "WON" } as never,
        });
        // Hook WON (AI-01) — ATOMIQUE avec SIGNED + deal WON : l'issue gagnée est figée DANS la même
        // transaction (jamais de fenêtre signé-sans-outcome). proposalId @unique = idempotence DB
        // (belt-and-suspenders avec la garde status===SIGNED ci-dessus). context = snapshot figé.
        await tx.proposalOutcome.create({
          data: {
            proposalId: proposal.id,
            outcome: "WON",
            decidedAt: signedAt,
            context: outcomeContext as never,
          } as never,
        });
        // Note : pas d'event "SIGNED" (ProposalEventType = SENT/OPENED/VIEWED uniquement, Plan 05-01).
        // La transition est tracée par Proposal.status=SIGNED + signedAt + le Signature record lui-même.

        // PROJ-01/02/03 — spin-up atomique du projet + tâches initiales (Plan 02-02).
        // Atomique avec SIGNED + deal WON + ProposalOutcome : pas de projet sans signature signée.
        // Idempotence : la garde `status === "SIGNED"` en early return court-circuite avant d'atteindre
        // cette transaction ; `proposalId @unique` est la dernière ligne de défense (P2025 concurrent
        // annule toute la transaction avant d'atteindre ce point, cf. Pitfall 2 RESEARCH).
        const project = await tx.project.create({
          data: {
            orgId: proposal.orgId,
            dealId: proposal.dealId,
            proposalId: proposal.id,
            title: (proposal.title.trim() || deal?.title || "Projet"),
            status: "ACTIVE",
            budgetSnapshot: budgetSnapshot as never,
          } as never,
        });
        await tx.task.createMany({
          data: [...proposal.lines]
            .sort((a, b) => a.position - b.position)
            .map((line) => ({
              projectId: project.id,
              title: line.description,
              position: line.position,
              done: false,
            })),
        });
        return { projectId: project.id };
      });
      createdProjectId = txResult.projectId;
    } catch (err: unknown) {
      // P2025 (Record not found) = la garde de statut a touché 0 ligne. Signature concurrente gagnante -> no-op
      // idempotent ; sinon la proposition a été rouverte pendant la signature -> 409, rien n'est signé.
      if ((err as { code?: string })?.code === "P2025") {
        await this.discardSignedPdf(signedPdfKey);
        const current = (await basePrisma.proposal.findUnique({
          where: { id: proposal.id },
        })) as { status: string; signedAt: Date | null } | null;
        if (current?.status !== "SIGNED") {
          throw contentChanged();
        }
        return {
          signerName: input.signerName,
          signedAt: (current?.signedAt ?? signedAt).toISOString(),
          status: "SIGNED",
          alreadySigned: true,
        };
      }
      throw err;
    }

    return {
      signerName: input.signerName,
      signedAt: signedAt.toISOString(),
      status: "SIGNED",
      alreadySigned: false,
      proposalId: proposal.id,
      // Données acompte pour l'orchestrateur apps/api (PAY-01) — JAMAIS transmises au client public.
      projectId: createdProjectId,
      grandTotal: quoteGrandTotal,
      ttcTotal: quoteTtcTotal,
      depositPercent: effectiveDepositPercent,
      orgId: proposal.orgId,
    };
  }

  // Efface le PDF d'une tentative perdante (il porte le nom et l'email du signataire, et aucune Signature ne le
  // référence). Uniquement après un rollback certain : le PDF d'une signature enregistrée n'est jamais touché.
  private async discardSignedPdf(key: string): Promise<void> {
    try {
      await this.storage.removeObjectKeys("signed", [key]);
    } catch (err: unknown) {
      this.logger.warn(`PDF d'une signature abandonnée non effacé : ${err instanceof Error ? err.name : "erreur inconnue"}`);
    }
  }

  // renderPdf : PDF d'une proposition déjà résolue. Même rendu pour le téléchargement public et pour la signature.
  private renderPdf(
    row: ResolvedProposalRow,
    content: Awaited<ReturnType<DeliveryService["buildRenderInput"]>>,
  ): Promise<Buffer> {
    return this.pdf.renderProposalPdf({
      title: row.title,
      bodyJson: row.bodyJson,
      lines: content.lines,
      grandTotal: content.grandTotal,
      vatTotals: content.vatTotals,
      org: { name: content.orgName },
      locale: content.locale,
    });
  }

  // getSignedPdf : re-download AUTHENTIFIÉ forOrg (dashboard opérateur). 404 cross-org (la proposition
  // d'une autre org est invisible sous forOrg) ; 404 si pas encore signée. Lit Signature.signedPdfKey
  // via la Proposal forOrg-scopée puis StorageService.getSignedPdf.
  async getSignedPdf(orgId: string, id: string): Promise<Buffer | null> {
    const proposal = (await forOrg(orgId).proposal.findUnique({
      where: { id },
      include: { signatures: { orderBy: { signedAt: "desc" }, take: 1 } } as never,
    })) as { status: string; signatures: { signedPdfKey: string }[] } | null;
    if (!proposal || proposal.status !== "SIGNED" || proposal.signatures.length === 0) {
      return null;
    }
    return this.storage.getSignedPdf(proposal.signatures[0].signedPdfKey);
  }

  // getSignedPdfByToken : re-download PUBLIC (client cookie-less). Résolu par hash, garde status
  // SIGNED (sinon null -> 404). JAMAIS forOrg, JAMAIS findMany.
  async getSignedPdfByToken(token: string): Promise<Buffer | null> {
    const proposal = (await basePrisma.proposal.findUnique({
      where: { shareTokenHash: hashToken(token) },
      include: { signatures: { orderBy: { signedAt: "desc" }, take: 1 } } as never,
    })) as { status: string; signatures: { signedPdfKey: string }[] } | null;
    if (!proposal || proposal.status !== "SIGNED" || proposal.signatures.length === 0) {
      return null;
    }
    return this.storage.getSignedPdf(proposal.signatures[0].signedPdfKey);
  }
}

// Empreinte SHA-256 de ce que le client lit avant de signer : corps, lignes, totaux (donc régime TVA) et émetteur.
// Calculée sur les valeurs lues en base (JSONB à ordre de clés stable), jamais sur une valeur venue du client.
function hashContent(content: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

function linesNeedReview(count: number): ConflictException {
  return new ConflictException({
    message: `${count} ligne(s) du devis restent à vérifier : confirmez ou corrigez-les avant l'envoi.`,
    i18nKey: "domain.proposals.lines_need_review",
    i18nArgs: { count },
    count,
  });
}

function contentChanged(): ConflictException {
  return new ConflictException({
    message: "La proposition a changé depuis son affichage.",
    i18nKey: "domain.proposals.content_changed",
  });
}

// Tronque une IPv4 à son /24 (x.y.z.0) — minimisation RGPD (T-5-privacy). IPv6 ou format inconnu ->
// non stocké (null). Jamais de PII brute, jamais de user-agent complet.
function buildEventMeta(meta?: { ip?: string }): { ip: string } | null {
  const ip = meta?.ip?.trim();
  if (!ip) return null;
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
  if (!v4) return null;
  return { ip: `${v4[1]}.${v4[2]}.${v4[3]}.0` };
}

// Tronque une IPv4 à son /24, ou null (IPv6/format inconnu/absente). Minimisation RGPD.
function truncateIp(ip?: string): string | null {
  const trimmed = ip?.trim();
  if (!trimmed) return null;
  const v4 = trimmed.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
  if (!v4) return null;
  return `${v4[1]}.${v4[2]}.${v4[3]}.0`;
}

// auditTrail (Signature.auditTrail) RGPD-borné : whitelist STRICTE de champs explicites — JAMAIS de
// spread d'un objet request, JAMAIS d'IP complète/User-Agent/PII. Snapshot borné (miroir de la règle
// ProposalEvent.meta du Plan 05-01).
function buildAuditTrail(
  signedAt: Date,
  ip: string | undefined,
  eventTypes: string[],
): { signedAt: string; ipTruncated: string | null; eventTypes: string[] } {
  return {
    signedAt: signedAt.toISOString(),
    ipTruncated: truncateIp(ip),
    // Types d'event observés (dédupliqués) — pas de timestamps/PII, juste la liste des types.
    eventTypes: [...new Set(eventTypes)],
  };
}
