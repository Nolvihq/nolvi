import type { ColumnType } from "kysely";
export type Generated<T> = T extends ColumnType<infer S, infer I, infer U>
  ? ColumnType<S, I | undefined, U>
  : ColumnType<T, T | undefined, T>;
export type Timestamp = ColumnType<Date, Date | string, Date | string>;

export const VatRegime = {
    FRANCHISE: "FRANCHISE",
    NORMAL: "NORMAL",
    INTRACOM: "INTRACOM"
} as const;
export type VatRegime = (typeof VatRegime)[keyof typeof VatRegime];
export const OperationCategory = {
    GOODS: "GOODS",
    SERVICES: "SERVICES",
    MIXED: "MIXED"
} as const;
export type OperationCategory = (typeof OperationCategory)[keyof typeof OperationCategory];
export const DealStatus = {
    LEAD: "LEAD",
    PROPOSAL_SENT: "PROPOSAL_SENT",
    WON: "WON",
    LOST: "LOST"
} as const;
export type DealStatus = (typeof DealStatus)[keyof typeof DealStatus];
export const ActivityType = {
    NOTE: "NOTE",
    CALL: "CALL",
    EMAIL: "EMAIL",
    MEETING: "MEETING"
} as const;
export type ActivityType = (typeof ActivityType)[keyof typeof ActivityType];
export const ProposalStatus = {
    DRAFT: "DRAFT",
    SENT: "SENT",
    SIGNED: "SIGNED"
} as const;
export type ProposalStatus = (typeof ProposalStatus)[keyof typeof ProposalStatus];
export const ProposalEventType = {
    SENT: "SENT",
    OPENED: "OPENED",
    VIEWED: "VIEWED"
} as const;
export type ProposalEventType = (typeof ProposalEventType)[keyof typeof ProposalEventType];
export const OutcomeKind = {
    WON: "WON",
    LOST: "LOST"
} as const;
export type OutcomeKind = (typeof OutcomeKind)[keyof typeof OutcomeKind];
export const ProjectStatus = {
    ACTIVE: "ACTIVE",
    COMPLETED: "COMPLETED",
    CANCELLED: "CANCELLED"
} as const;
export type ProjectStatus = (typeof ProjectStatus)[keyof typeof ProjectStatus];
export const TimeEntryStatus = {
    DRAFT: "DRAFT",
    SUBMITTED: "SUBMITTED",
    APPROVED: "APPROVED",
    REJECTED: "REJECTED"
} as const;
export type TimeEntryStatus = (typeof TimeEntryStatus)[keyof typeof TimeEntryStatus];
export const InvoiceStatus = {
    DRAFT: "DRAFT",
    ISSUED: "ISSUED",
    PAID: "PAID"
} as const;
export type InvoiceStatus = (typeof InvoiceStatus)[keyof typeof InvoiceStatus];
export const InvoiceDocType = {
    INVOICE: "INVOICE",
    CREDIT_NOTE: "CREDIT_NOTE"
} as const;
export type InvoiceDocType = (typeof InvoiceDocType)[keyof typeof InvoiceDocType];
export const InvoiceSeries = {
    FA: "FA",
    AV: "AV"
} as const;
export type InvoiceSeries = (typeof InvoiceSeries)[keyof typeof InvoiceSeries];
export const InvoiceSource = {
    BUDGET: "BUDGET",
    TIME: "TIME",
    FREE: "FREE",
    DEPOSIT: "DEPOSIT"
} as const;
export type InvoiceSource = (typeof InvoiceSource)[keyof typeof InvoiceSource];
export const DepositEmailStatus = {
    PENDING: "PENDING",
    SENT: "SENT",
    FAILED: "FAILED",
    NO_SMTP: "NO_SMTP",
    NO_RECIPIENT: "NO_RECIPIENT"
} as const;
export type DepositEmailStatus = (typeof DepositEmailStatus)[keyof typeof DepositEmailStatus];
export const InvoicePaymentMethod = {
    TRANSFER: "TRANSFER",
    CHECK: "CHECK",
    OTHER: "OTHER"
} as const;
export type InvoicePaymentMethod = (typeof InvoicePaymentMethod)[keyof typeof InvoicePaymentMethod];
export const FacturxStatus = {
    PENDING: "PENDING",
    FAILED: "FAILED",
    DONE: "DONE"
} as const;
export type FacturxStatus = (typeof FacturxStatus)[keyof typeof FacturxStatus];
export const TimerState = {
    RUNNING: "RUNNING",
    PAUSED: "PAUSED"
} as const;
export type TimerState = (typeof TimerState)[keyof typeof TimerState];
export const PaymentKind = {
    DEPOSIT: "DEPOSIT",
    BALANCE: "BALANCE",
    INVOICE: "INVOICE"
} as const;
export type PaymentKind = (typeof PaymentKind)[keyof typeof PaymentKind];
export const PaymentStatus = {
    PENDING: "PENDING",
    PAID: "PAID",
    FAILED: "FAILED"
} as const;
export type PaymentStatus = (typeof PaymentStatus)[keyof typeof PaymentStatus];
export const DeliveryStatus = {
    PENDING: "PENDING",
    DELIVERED: "DELIVERED",
    FAILED: "FAILED"
} as const;
export type DeliveryStatus = (typeof DeliveryStatus)[keyof typeof DeliveryStatus];
export const LegalDocumentKind = {
    TERMS: "TERMS",
    PRIVACY: "PRIVACY"
} as const;
export type LegalDocumentKind = (typeof LegalDocumentKind)[keyof typeof LegalDocumentKind];
export const UsageKind = {
    AI: "AI",
    PDF: "PDF"
} as const;
export type UsageKind = (typeof UsageKind)[keyof typeof UsageKind];
export const OrgExportKind = {
    RGPD: "RGPD",
    INVOICES: "INVOICES"
} as const;
export type OrgExportKind = (typeof OrgExportKind)[keyof typeof OrgExportKind];
export const OrgExportStatus = {
    PENDING: "PENDING",
    RUNNING: "RUNNING",
    DONE: "DONE",
    FAILED: "FAILED"
} as const;
export type OrgExportStatus = (typeof OrgExportStatus)[keyof typeof OrgExportStatus];
export const OrgExportDelivery = {
    ATTACHMENT: "ATTACHMENT",
    LINK: "LINK"
} as const;
export type OrgExportDelivery = (typeof OrgExportDelivery)[keyof typeof OrgExportDelivery];
export const McpToolOutcome = {
    OK: "OK",
    REFUSED_SCOPE: "REFUSED_SCOPE",
    REFUSED_ROLE: "REFUSED_ROLE",
    VALIDATION_ERROR: "VALIDATION_ERROR",
    NOT_FOUND: "NOT_FOUND",
    ERROR: "ERROR"
} as const;
export type McpToolOutcome = (typeof McpToolOutcome)[keyof typeof McpToolOutcome];
export const EInvoiceProvider = {
    SUPER_PDP: "SUPER_PDP"
} as const;
export type EInvoiceProvider = (typeof EInvoiceProvider)[keyof typeof EInvoiceProvider];
export const EInvoiceConnectionStatus = {
    ACTIVE: "ACTIVE",
    BLOCKED: "BLOCKED",
    DISCONNECTED: "DISCONNECTED"
} as const;
export type EInvoiceConnectionStatus = (typeof EInvoiceConnectionStatus)[keyof typeof EInvoiceConnectionStatus];
export const InvoiceTransmissionStatus = {
    PENDING: "PENDING",
    SUBMITTING: "SUBMITTING",
    SUBMITTED: "SUBMITTED",
    DEPOSITED: "DEPOSITED",
    REJECTED: "REJECTED",
    REFUSED: "REFUSED",
    FAILED: "FAILED",
    NOT_APPLICABLE: "NOT_APPLICABLE"
} as const;
export type InvoiceTransmissionStatus = (typeof InvoiceTransmissionStatus)[keyof typeof InvoiceTransmissionStatus];
export const InvoiceTransmissionEventKind = {
    QUEUED: "QUEUED",
    FILE_FROZEN: "FILE_FROZEN",
    SENT: "SENT",
    FAILED: "FAILED",
    RETRIED: "RETRIED",
    PA_LIFECYCLE: "PA_LIFECYCLE",
    PA_REJECTED: "PA_REJECTED",
    PA_OTHER: "PA_OTHER",
    COLLECTION_QUEUED: "COLLECTION_QUEUED",
    COLLECTION_SENT: "COLLECTION_SENT",
    COLLECTION_RETRYING: "COLLECTION_RETRYING",
    COLLECTION_FAILED: "COLLECTION_FAILED"
} as const;
export type InvoiceTransmissionEventKind = (typeof InvoiceTransmissionEventKind)[keyof typeof InvoiceTransmissionEventKind];
export const InvoiceCollectionNoticeStatus = {
    QUEUED: "QUEUED",
    SENDING: "SENDING",
    SENT: "SENT",
    FAILED: "FAILED",
    NOT_DUE: "NOT_DUE"
} as const;
export type InvoiceCollectionNoticeStatus = (typeof InvoiceCollectionNoticeStatus)[keyof typeof InvoiceCollectionNoticeStatus];
export const RefundStatus = {
    QUEUED: "QUEUED",
    BLOCKED: "BLOCKED",
    SUBMITTING: "SUBMITTING",
    PENDING: "PENDING",
    SUCCEEDED: "SUCCEEDED",
    FAILED: "FAILED",
    MANUAL_REQUIRED: "MANUAL_REQUIRED",
    MANUAL_DONE: "MANUAL_DONE",
    NOT_REQUIRED: "NOT_REQUIRED"
} as const;
export type RefundStatus = (typeof RefundStatus)[keyof typeof RefundStatus];
export const RefundBlockReason = {
    DISPUTE_OPEN: "DISPUTE_OPEN",
    DISPUTE_LOST: "DISPUTE_LOST",
    PAYMENT_UNSETTLED: "PAYMENT_UNSETTLED"
} as const;
export type RefundBlockReason = (typeof RefundBlockReason)[keyof typeof RefundBlockReason];
export const RefundChannel = {
    CARD: "CARD",
    SEPA_DEBIT: "SEPA_DEBIT",
    OTHER: "OTHER"
} as const;
export type RefundChannel = (typeof RefundChannel)[keyof typeof RefundChannel];
export const RefundEventKind = {
    CREATED: "CREATED",
    SUBMITTED: "SUBMITTED",
    PENDING: "PENDING",
    SUCCEEDED: "SUCCEEDED",
    FAILED: "FAILED",
    BLOCKED: "BLOCKED",
    RESUMED: "RESUMED",
    NOT_REQUIRED: "NOT_REQUIRED",
    RETRIED: "RETRIED",
    MANUAL_MARKED: "MANUAL_MARKED",
    DISPUTE_NOTED: "DISPUTE_NOTED",
    STRIPE_CANCELED: "STRIPE_CANCELED"
} as const;
export type RefundEventKind = (typeof RefundEventKind)[keyof typeof RefundEventKind];
export const BankStatementFormat = {
    CAMT053: "CAMT053",
    OFX: "OFX",
    CSV: "CSV"
} as const;
export type BankStatementFormat = (typeof BankStatementFormat)[keyof typeof BankStatementFormat];
export const BankTransactionStatus = {
    UNMATCHED: "UNMATCHED",
    SUGGESTED: "SUGGESTED",
    CONFIRMED: "CONFIRMED",
    IGNORED: "IGNORED"
} as const;
export type BankTransactionStatus = (typeof BankTransactionStatus)[keyof typeof BankTransactionStatus];
export const BankMatchKind = {
    SAFE: "SAFE",
    REVIEW: "REVIEW"
} as const;
export type BankMatchKind = (typeof BankMatchKind)[keyof typeof BankMatchKind];
export type ApiKey = {
    id: string;
    orgId: string;
    name: string;
    keyHash: string;
    prefix: string;
    revokedAt: Timestamp | null;
    createdAt: Generated<Timestamp>;
    userId: string | null;
};
export type BankStatementImport = {
    id: string;
    orgId: string;
    format: BankStatementFormat;
    accountLabel: string | null;
    periodFrom: Timestamp | null;
    periodTo: Timestamp;
    creditCount: number;
    createdById: string;
    createdAt: Generated<Timestamp>;
};
export type BankTransaction = {
    id: string;
    orgId: string;
    importId: string;
    valueDate: Timestamp;
    amountCents: number;
    currency: Generated<string>;
    label: string;
    payerName: string | null;
    bankRef: string | null;
    fingerprint: string;
    status: Generated<BankTransactionStatus>;
    matchKind: BankMatchKind | null;
    gapCents: number | null;
    invoiceId: string | null;
    decidedById: string | null;
    decidedAt: Timestamp | null;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type ClientOrg = {
    id: string;
    orgId: string;
    name: string;
    siren: string | null;
    country: Generated<string>;
    street: string | null;
    postalCode: string | null;
    city: string | null;
    isPublicEntity: Generated<boolean>;
    routingAddress: string | null;
    serviceCode: string | null;
    createdAt: Generated<Timestamp>;
};
export type Contact = {
    id: string;
    orgId: string;
    name: string;
    email: string;
    organizationName: string | null;
    clientOrgId: string | null;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type Deal = {
    id: string;
    orgId: string;
    contactId: string;
    title: string;
    status: Generated<DealStatus>;
    amount: string | null;
    position: Generated<number>;
    clientOrgId: string | null;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type DealActivity = {
    id: string;
    dealId: string;
    type: ActivityType;
    content: string;
    createdAt: Generated<Timestamp>;
};
export type EInvoiceConnection = {
    id: string;
    orgId: string;
    provider: Generated<EInvoiceProvider>;
    status: EInvoiceConnectionStatus;
    credentialsCipher: string | null;
    credentialsKeyId: string | null;
    env: string | null;
    companySiren: string | null;
    activatedAt: Timestamp | null;
    lastTestAt: Timestamp | null;
    lastTestOk: boolean | null;
    lastTestErrorCode: string | null;
    lastEventId: string | null;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type InstanceState = {
    key: string;
    value: string | null;
    createdAt: Generated<Timestamp>;
};
export type Invoice = {
    id: string;
    orgId: string;
    projectId: string | null;
    clientOrgId: string | null;
    docType: Generated<InvoiceDocType>;
    series: Generated<InvoiceSeries>;
    status: Generated<InvoiceStatus>;
    invoiceNumber: string | null;
    issuedAt: Timestamp | null;
    dueDate: Timestamp | null;
    correctedInvoiceId: string | null;
    vatSnapshot: unknown | null;
    sellerSnapshot: unknown | null;
    buyerSnapshot: unknown | null;
    operationCategory: Generated<OperationCategory | null>;
    deliveryAddress: unknown | null;
    htTotal: string | null;
    vatTotal: string | null;
    ttcTotal: string | null;
    currency: Generated<string>;
    facturxStatus: FacturxStatus | null;
    facturxError: string | null;
    paidAt: Timestamp | null;
    paymentMethod: InvoicePaymentMethod | null;
    lastReminderAt: Timestamp | null;
    reminderCount: Generated<number>;
    depositPaymentId: string | null;
    depositSnapshot: unknown | null;
    priorInvoiceRefs: unknown | null;
    depositSelection: unknown | null;
    depositEmailStatus: DepositEmailStatus | null;
    depositEmailAt: Timestamp | null;
    issuedBeforeDepositCutover: Generated<boolean>;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
    commitmentNumber: string | null;
};
export type InvoiceCollectionNotice = {
    id: string;
    orgId: string;
    invoiceId: string;
    transmissionId: string;
    status: InvoiceCollectionNoticeStatus;
    reportedData: unknown;
    paidOn: string;
    currency: Generated<string>;
    attempts: Generated<number>;
    nextAttemptAt: Timestamp | null;
    lockedUntil: Timestamp | null;
    sendStartedAt: Timestamp | null;
    paEventId: string | null;
    lastErrorCode: string | null;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type InvoiceCounter = {
    id: string;
    orgId: string;
    year: number;
    series: InvoiceSeries;
    last: Generated<number>;
};
export type InvoiceLine = {
    id: string;
    invoiceId: string;
    sourceType: Generated<InvoiceSource>;
    timeEntryId: string | null;
    description: string;
    quantity: string;
    unitPrice: string;
    vatRate: Generated<string>;
    position: number;
    depositInvoiceId: string | null;
    depositPaymentId: string | null;
};
export type InvoiceTransmission = {
    id: string;
    orgId: string;
    invoiceId: string;
    status: InvoiceTransmissionStatus;
    reasonCode: string | null;
    lifecycleCode: string | null;
    paInvoiceId: string | null;
    paReason: string | null;
    frozenKey: string | null;
    frozenSha256: string | null;
    attempts: Generated<number>;
    fileAttempts: Generated<number>;
    nextAttemptAt: Timestamp | null;
    lockedUntil: Timestamp | null;
    submitStartedAt: Timestamp | null;
    lastEventAt: Timestamp | null;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type InvoiceTransmissionEvent = {
    id: string;
    orgId: string;
    transmissionId: string;
    kind: InvoiceTransmissionEventKind;
    paEventId: string | null;
    lifecycleCode: string | null;
    rawCode: string | null;
    reason: string | null;
    occurredAt: Timestamp;
    createdAt: Generated<Timestamp>;
};
export type LegalAcceptance = {
    id: string;
    userId: string;
    document: LegalDocumentKind;
    version: string;
    acceptedAt: Generated<Timestamp>;
};
export type McpAudit = {
    id: string;
    orgId: string;
    userId: string | null;
    connectionId: string | null;
    apiKeyId: string | null;
    tool: string;
    outcome: McpToolOutcome;
    targetId: string | null;
    createdAt: Generated<Timestamp>;
};
export type McpConnection = {
    id: string;
    orgId: string;
    userId: string;
    clientId: string;
    clientName: string;
    readOnly: boolean;
    createdAt: Generated<Timestamp>;
    lastUsedAt: Timestamp | null;
};
export type MemberProfile = {
    id: string;
    orgId: string;
    userId: string;
    weeklyCapacityHours: Generated<string>;
    costRate: string | null;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type Organization = {
    id: string;
    name: string;
    slug: string;
    logo: string | null;
    metadata: string | null;
    createdAt: Generated<Timestamp>;
    defaultDepositPercent: Generated<number>;
    vatRegime: Generated<VatRegime>;
    vatNumber: string | null;
    defaultVatRate: Generated<string>;
    country: Generated<string>;
    defaultLocale: Generated<string>;
    siret: string | null;
    vatOnDebits: Generated<boolean>;
    defaultOperationCategory: Generated<OperationCategory>;
    routingAddress: string | null;
    legalStreet: string | null;
    legalPostalCode: string | null;
    legalCity: string | null;
    legalCountry: Generated<string>;
    brandColor: string | null;
    contactEmail: string | null;
    onboardingCompletedAt: Timestamp | null;
    aiEnabled: Generated<boolean>;
    invoiceExportEnabled: Generated<boolean>;
    mcpEnabled: Generated<boolean>;
};
export type OrgExport = {
    id: string;
    orgId: string;
    kind: OrgExportKind;
    period: string | null;
    status: Generated<OrgExportStatus>;
    delivery: OrgExportDelivery | null;
    objectKey: string | null;
    sizeBytes: string | null;
    requestedBy: string | null;
    errorCode: string | null;
    createdAt: Generated<Timestamp>;
    startedAt: Timestamp | null;
    finishedAt: Timestamp | null;
    expiresAt: Timestamp | null;
    downloadedAt: Timestamp | null;
};
export type OrgNote = {
    id: string;
    orgId: string;
    body: string;
    meta: unknown | null;
    createdAt: Generated<Timestamp>;
};
export type Payment = {
    id: string;
    orgId: string;
    projectId: string | null;
    stripePaymentIntentId: string;
    kind: Generated<PaymentKind>;
    status: Generated<PaymentStatus>;
    amountCents: number;
    currency: Generated<string>;
    paymentTokenHash: string | null;
    invoiceId: string | null;
    tokenExpiresAt: Timestamp | null;
    tokenRevokedAt: Timestamp | null;
    tokenKid: string | null;
    paidAt: Timestamp | null;
    legacyUninvoiced: Generated<boolean>;
    legacySweptAt: Timestamp | null;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type PortalFile = {
    id: string;
    orgId: string;
    contactId: string;
    filename: string;
    objectKey: string;
    contentType: string;
    sizeBytes: number;
    uploadedAt: Generated<Timestamp>;
};
export type PortalSession = {
    id: string;
    contactId: string;
    tokenHash: string;
    expiresAt: Timestamp;
    usedAt: Timestamp | null;
    createdAt: Generated<Timestamp>;
};
export type PricingItem = {
    id: string;
    orgId: string;
    name: string;
    unitPrice: string;
    unit: string | null;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type ProcessedStripeEvent = {
    id: string;
    eventId: string;
    type: string;
    createdAt: Generated<Timestamp>;
};
export type Project = {
    id: string;
    orgId: string;
    dealId: string;
    proposalId: string;
    title: string;
    status: Generated<ProjectStatus>;
    budgetSnapshot: unknown;
    hourlyRate: Generated<string>;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type Proposal = {
    id: string;
    orgId: string;
    dealId: string;
    title: string;
    bodyJson: unknown;
    status: Generated<ProposalStatus>;
    shareTokenHash: string | null;
    depositPercent: number | null;
    sentAt: Timestamp | null;
    signedAt: Timestamp | null;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type ProposalEvent = {
    id: string;
    proposalId: string;
    type: ProposalEventType;
    occurredAt: Generated<Timestamp>;
    meta: unknown | null;
};
export type ProposalOutcome = {
    id: string;
    proposalId: string;
    outcome: OutcomeKind;
    decidedAt: Generated<Timestamp>;
    reason: string | null;
    context: unknown;
};
export type ProposalTemplate = {
    id: string;
    orgId: string;
    name: string;
    bodyJson: unknown;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type QuoteLine = {
    id: string;
    proposalId: string;
    description: string;
    quantity: Generated<string>;
    unitPrice: string;
    vatRate: Generated<string>;
    position: number;
    needsReview: Generated<boolean>;
};
export type Refund = {
    id: string;
    orgId: string;
    creditNoteId: string;
    invoiceId: string;
    paymentId: string | null;
    status: RefundStatus;
    blockReason: RefundBlockReason | null;
    amountCents: number;
    currency: Generated<string>;
    channel: RefundChannel | null;
    stripeRefundId: string | null;
    attempts: Generated<number>;
    keyAttempt: Generated<number>;
    nextAttemptAt: Timestamp | null;
    lockedUntil: Timestamp | null;
    submitStartedAt: Timestamp | null;
    failureCode: string | null;
    lastCheckedAt: Timestamp | null;
    succeededAt: Timestamp | null;
    manualDate: Timestamp | null;
    manualMethod: InvoicePaymentMethod | null;
    manualNote: string | null;
    manualByUserId: string | null;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type RefundEvent = {
    id: string;
    orgId: string;
    refundId: string;
    kind: RefundEventKind;
    stripeEventId: string | null;
    actorUserId: string | null;
    code: string | null;
    occurredAt: Generated<Timestamp>;
    createdAt: Generated<Timestamp>;
};
export type Signature = {
    id: string;
    proposalId: string;
    signerName: string;
    signerEmail: string;
    signedAt: Generated<Timestamp>;
    documentHash: string;
    signedPdfKey: string;
    auditTrail: unknown | null;
};
export type Task = {
    id: string;
    projectId: string;
    title: string;
    done: Generated<boolean>;
    position: number;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type TimeEntry = {
    id: string;
    orgId: string;
    projectId: string;
    taskId: string | null;
    userId: string;
    date: Timestamp;
    durationMinutes: number;
    description: string | null;
    billable: Generated<boolean>;
    hourlyRate: string;
    costRate: string | null;
    status: Generated<TimeEntryStatus>;
    approvedById: string | null;
    approvedAt: Timestamp | null;
    invoicedAt: Timestamp | null;
    invoiceId: string | null;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type TimerSession = {
    id: string;
    orgId: string;
    userId: string;
    projectId: string;
    taskId: string | null;
    description: string | null;
    billable: Generated<boolean>;
    state: TimerState;
    startedAt: Timestamp;
    segmentStartedAt: Timestamp | null;
    accumulatedSeconds: Generated<number>;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type UsageCounter = {
    id: string;
    orgId: string;
    kind: UsageKind;
    period: string;
    count: Generated<number>;
};
export type WebhookDelivery = {
    id: string;
    webhookEndpointId: string;
    event: string;
    payload: unknown;
    status: Generated<DeliveryStatus>;
    responseCode: number | null;
    attemptCount: Generated<number>;
    deliveredAt: Timestamp | null;
    createdAt: Generated<Timestamp>;
};
export type WebhookEndpoint = {
    id: string;
    orgId: string;
    url: string;
    secret: string;
    events: string[];
    active: Generated<boolean>;
    createdAt: Generated<Timestamp>;
    updatedAt: Timestamp;
};
export type DB = {
    ApiKey: ApiKey;
    BankStatementImport: BankStatementImport;
    BankTransaction: BankTransaction;
    ClientOrg: ClientOrg;
    Contact: Contact;
    Deal: Deal;
    DealActivity: DealActivity;
    EInvoiceConnection: EInvoiceConnection;
    InstanceState: InstanceState;
    Invoice: Invoice;
    InvoiceCollectionNotice: InvoiceCollectionNotice;
    InvoiceCounter: InvoiceCounter;
    InvoiceLine: InvoiceLine;
    InvoiceTransmission: InvoiceTransmission;
    InvoiceTransmissionEvent: InvoiceTransmissionEvent;
    LegalAcceptance: LegalAcceptance;
    McpAudit: McpAudit;
    McpConnection: McpConnection;
    MemberProfile: MemberProfile;
    organization: Organization;
    OrgExport: OrgExport;
    OrgNote: OrgNote;
    Payment: Payment;
    PortalFile: PortalFile;
    PortalSession: PortalSession;
    PricingItem: PricingItem;
    ProcessedStripeEvent: ProcessedStripeEvent;
    Project: Project;
    Proposal: Proposal;
    ProposalEvent: ProposalEvent;
    ProposalOutcome: ProposalOutcome;
    ProposalTemplate: ProposalTemplate;
    QuoteLine: QuoteLine;
    Refund: Refund;
    RefundEvent: RefundEvent;
    Signature: Signature;
    Task: Task;
    TimeEntry: TimeEntry;
    TimerSession: TimerSession;
    UsageCounter: UsageCounter;
    WebhookDelivery: WebhookDelivery;
    WebhookEndpoint: WebhookEndpoint;
};
