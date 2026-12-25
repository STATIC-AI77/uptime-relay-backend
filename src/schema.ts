import { sql, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'
import { relations } from 'drizzle-orm/relations'
import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-zod'
import { z } from 'zod'
import type {
  DamageClaimPacket,
  EscrowBreakdown,
  InspectionResult,
} from '../contract/types.ts'

// Validate UUID - direct validator for UUID strings
export const uuidSchema = z.uuid()

// Account status enum
export const AccountStatus = {
  ACTIVE: 'active',
  INACTIVE: 'inactive',
  SUSPENDED: 'suspended',
} as const

export type AccountStatusType = (typeof AccountStatus)[keyof typeof AccountStatus]

export const accounts = pgTable(
  'accounts',
  {
    uuid: uuid('uuid').defaultRandom().primaryKey(),
    fullName: text('full_name').notNull(),
    phone: varchar('phone', { length: 256 }),
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow(),
    email: text('email').notNull(), // stored in lower case; unique regardless of case
    isSuperAdmin: boolean('is_super_admin').default(false),
    status: text('status', { enum: ['active', 'inactive', 'suspended'] })
      .default('active')
      .notNull(),
  },
  (table) => [uniqueIndex('accounts_email_lower_unique').on(sql`lower(${table.email})`)]
).enableRLS()

export const accountRelations = relations(accounts, ({ many }) => ({
  workspaces: many(workspaceMemberships),
  profiles: many(profiles),
}))

// In drizzle-zod 0.7.0, schema customization must be done differently
export const accountInsertSchema = createInsertSchema(accounts)
export const accountSelectSchema = createSelectSchema(accounts)
export const accountUpdateSchema = createUpdateSchema(accounts)

// Use drizzle-orm's inference types directly to avoid zod compatibility issues
export type AccountInsertType = InferInsertModel<typeof accounts>
export type AccountSelectType = InferSelectModel<typeof accounts>

// Workspaces belong to a user/account, has many profiles.
export const workspaces = pgTable('workspaces', {
  uuid: uuid('uuid').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow(),
  // RESTRICT: an owner cannot be deleted while they own a workspace.
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.uuid, { onDelete: 'restrict' }),
}).enableRLS()

export const workspaceRelations = relations(workspaces, ({ one, many }) => ({
  account: one(accounts, {
    fields: [workspaces.accountId],
    references: [accounts.uuid],
  }),
  profiles: many(profiles),
  memberships: many(workspaceMemberships),
}))

export const workspaceInsertSchema = createInsertSchema(workspaces)
export const workspaceSelectSchema = createSelectSchema(workspaces)

export type WorkspaceInsertType = InferInsertModel<typeof workspaces>
export type WorkspaceSelectType = InferSelectModel<typeof workspaces>

export const profiles = pgTable(
  'profiles',
  {
    uuid: uuid('uuid').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.uuid, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.uuid, { onDelete: 'cascade' }),
  },
  (table) => [
    unique('unique_account_workspace').on(table.accountId, table.workspaceId),
    index('profiles_account_id_idx').on(table.accountId),
    index('profiles_workspace_id_idx').on(table.workspaceId),
    index('profiles_workspace_account_idx').on(table.workspaceId, table.accountId),
  ]
).enableRLS()

export const profileRelations = relations(profiles, ({ one }) => ({
  account: one(accounts, {
    fields: [profiles.accountId],
    references: [accounts.uuid],
  }),
  workspace: one(workspaces, {
    fields: [profiles.workspaceId],
    references: [workspaces.uuid],
  }),
}))

export const profileInsertSchema = createInsertSchema(profiles)
export const profileSelectSchema = createSelectSchema(profiles)

export type ProfileInsertType = InferInsertModel<typeof profiles>
export type ProfileSelectType = InferSelectModel<typeof profiles>

export const workspaceMemberships = pgTable(
  'workspace_memberships',
  {
    uuid: uuid('uuid').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.uuid, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.uuid, { onDelete: 'cascade' }),
    role: text('role', { enum: ['admin', 'user'] }).notNull(),
  },
  (table) => [
    unique('unique_membership_per_workspace').on(table.accountId, table.workspaceId),
    index('memberships_account_id_idx').on(table.accountId),
    index('memberships_workspace_id_idx').on(table.workspaceId),
  ]
).enableRLS()

export const workspaceMembershipsRelations = relations(workspaceMemberships, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [workspaceMemberships.workspaceId],
    references: [workspaces.uuid],
  }),
  account: one(accounts, {
    fields: [workspaceMemberships.accountId],
    references: [accounts.uuid],
  }),
}))

export const workspaceMembershipInsertSchema = createInsertSchema(workspaceMemberships)
export const workspaceMembershipSelectSchema = createSelectSchema(workspaceMemberships)

export type WorkspaceMembershipInsertType = InferInsertModel<typeof workspaceMemberships>
export type WorkspaceMembershipSelectType = InferSelectModel<typeof workspaceMemberships>

// A person joins a workspace only by accepting an invitation, signed in with the invited email.
export const workspaceInvitations = pgTable(
  'workspace_invitations',
  {
    uuid: uuid('uuid').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.uuid, { onDelete: 'cascade' }),
    email: text('email').notNull(), // stored in lower case
    role: text('role', { enum: ['admin', 'user'] }).notNull(),
    tokenHash: text('token_hash').notNull().unique(), // SHA-256 of the token; the token itself is never stored
    status: text('status', { enum: ['pending', 'accepted', 'cancelled', 'expired'] })
      .default('pending')
      .notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => accounts.uuid, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow(),
    expiresAt: timestamp('expires_at', { precision: 6, withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('invitations_one_pending_per_email')
      .on(table.workspaceId, table.email)
      .where(sql`${table.status} = 'pending'`),
  ]
).enableRLS()

export const workspaceInvitationSelectSchema = createSelectSchema(workspaceInvitations)

// Audit Log table for tracking admin operations and sensitive actions.
// No foreign keys on purpose: the log must outlive the rows it describes.
export const auditLogs = pgTable(
  'audit_logs',
  {
    uuid: uuid('uuid').defaultRandom().primaryKey(),
    action: text('action').notNull(), // e.g., "account_status_updated", "role_changed", "workspace_deleted"
    entityType: text('entity_type').notNull(), // e.g., "account", "workspace", "membership"
    entityId: uuid('entity_id').notNull(), // UUID of the affected entity
    actorId: uuid('actor_id').notNull(), // UUID of the user performing the action
    actorEmail: text('actor_email').notNull(), // Email for easier identification
    targetId: uuid('target_id'), // UUID of the target user/entity (for actions affecting others)
    targetEmail: text('target_email'), // Email of the target user
    details: jsonb('details'), // Additional context (old values, new values, etc.)
    ipAddress: text('ip_address'), // IP address of the actor
    userAgent: text('user_agent'), // User agent string
    workspaceId: uuid('workspace_id'), // Workspace context if applicable
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow(),
  },
  (table) => [
    index('audit_logs_action_idx').on(table.action),
    index('audit_logs_actor_id_idx').on(table.actorId),
    index('audit_logs_entity_type_idx').on(table.entityType),
    index('audit_logs_entity_id_idx').on(table.entityId),
    index('audit_logs_created_at_idx').on(table.createdAt),
    index('audit_logs_workspace_id_idx').on(table.workspaceId),
  ]
).enableRLS()

export const auditLogRelations = relations(auditLogs, ({ one }) => ({
  actor: one(accounts, {
    fields: [auditLogs.actorId],
    references: [accounts.uuid],
  }),
  target: one(accounts, {
    fields: [auditLogs.targetId],
    references: [accounts.uuid],
  }),
  workspace: one(workspaces, {
    fields: [auditLogs.workspaceId],
    references: [workspaces.uuid],
  }),
}))

export const auditLogInsertSchema = createInsertSchema(auditLogs)
export const auditLogSelectSchema = createSelectSchema(auditLogs)

export type AuditLogInsertType = InferInsertModel<typeof auditLogs>
export type AuditLogSelectType = InferSelectModel<typeof auditLogs>

// ---------------------------------------------------------------------------
// UptimeRelay Core Domain Tables
// ---------------------------------------------------------------------------

export const units = pgTable(
  'units',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    type: text('type', {
      enum: ['FACTORY', 'DEALER', 'CNC_WORKSHOP', 'REWIND_SHOP'],
    }).notNull(),
    zone: text('zone', {
      enum: ['HINGNA_MIDC', 'BUTIBORI_MIDC', 'MIHAN'],
    }).notNull(),
    address: text('address').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    gstin: varchar('gstin', { length: 15 }).notNull(),
    contactName: text('contact_name').notNull(),
    contactPhone: varchar('contact_phone', { length: 32 }).notNull(),
    trustScore: integer('trust_score').default(80).notNull(),
    swapsCompleted: integer('swaps_completed').default(0).notNull(),
    usedListingSuspended: boolean('used_listing_suspended').default(false).notNull(),
    bountyWalletBalanceInr: integer('bounty_wallet_balance_inr').default(5000).notNull(),
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('units_zone_idx').on(table.zone), index('units_type_idx').on(table.type)]
).enableRLS()

export const ghostInventory = pgTable(
  'ghost_inventory',
  {
    id: text('id').primaryKey(),
    unitId: text('unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'cascade' }),
    sku: text('sku').notNull(),
    normalizedSku: text('normalized_sku').notNull(),
    partName: text('part_name').notNull(),
    brand: text('brand').notNull(),
    category: text('category', {
      enum: [
        'BEARING',
        'V_BELT',
        'PROXIMITY_SENSOR',
        'SOLENOID_VALVE',
        'VFD_DRIVE',
        'HYDRAULIC_VALVE',
        'OTHER',
      ],
    }).notNull(),
    estimatedQtyMin: integer('estimated_qty_min').default(1).notNull(),
    estimatedQtyMax: integer('estimated_qty_max').default(2).notNull(),
    confidenceScore: doublePrecision('confidence_score').default(0.75).notNull(),
    lastPurchasedAt: timestamp('last_purchased_at', { precision: 6, withTimezone: true }),
    sourceType: text('source_type', {
      enum: ['HANDWRITTEN_REGISTER', 'TALLY_CSV', 'GST_INVOICE_PDF', 'MANUAL_SEED'],
    }).notNull(),
    rawSnippet: text('raw_snippet'),
    unitPriceInr: integer('unit_price_inr').notNull(),
    partCondition: text('part_condition', {
      enum: ['NEW_WITH_PAPERS', 'USED_NO_PAPERS'],
    })
      .default('NEW_WITH_PAPERS')
      .notNull(),
    provenanceNote: text('provenance_note'),
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('ghost_inventory_unit_idx').on(table.unitId),
    index('ghost_inventory_norm_sku_idx').on(table.normalizedSku),
  ]
).enableRLS()

export const skuEquivalents = pgTable(
  'sku_equivalents',
  {
    id: text('id').primaryKey(),
    primarySku: text('primary_sku').notNull(),
    equivalentSku: text('equivalent_sku').notNull(),
    primaryBrand: text('primary_brand').notNull(),
    equivalentBrand: text('equivalent_brand').notNull(),
    category: text('category', {
      enum: [
        'BEARING',
        'V_BELT',
        'PROXIMITY_SENSOR',
        'SOLENOID_VALVE',
        'VFD_DRIVE',
        'HYDRAULIC_VALVE',
        'OTHER',
      ],
    }).notNull(),
    specs: jsonb('specs').$type<Record<string, string | number>>().notNull(),
    compatibilityScore: doublePrecision('compatibility_score').default(0.95).notNull(),
    notes: text('notes'),
  },
  (table) => [
    index('sku_equivalents_primary_idx').on(table.primarySku),
    index('sku_equivalents_equiv_idx').on(table.equivalentSku),
  ]
).enableRLS()

export const crisisRequests = pgTable(
  'crisis_requests',
  {
    id: text('id').primaryKey(),
    requestingUnitId: text('requesting_unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'cascade' }),
    requestedSku: text('requested_sku').notNull(),
    partDescription: text('part_description').notNull(),
    category: text('category', {
      enum: [
        'BEARING',
        'V_BELT',
        'PROXIMITY_SENSOR',
        'SOLENOID_VALVE',
        'VFD_DRIVE',
        'HYDRAULIC_VALVE',
        'OTHER',
      ],
    }).notNull(),
    hourlyDowntimeCostInr: integer('hourly_downtime_cost_inr').notNull(),
    oemLeadTimeHours: integer('oem_lead_time_hours').default(72).notNull(),
    status: text('status', {
      enum: ['OPEN', 'PINGING', 'RESOLVED', 'CANCELLED'],
    })
      .default('OPEN')
      .notNull(),
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp('resolved_at', { precision: 6, withTimezone: true }),
  },
  (table) => [index('crisis_requests_unit_idx').on(table.requestingUnitId)]
).enableRLS()

export const pings = pgTable(
  'pings',
  {
    id: text('id').primaryKey(),
    crisisId: text('crisis_id')
      .notNull()
      .references(() => crisisRequests.id, { onDelete: 'cascade' }),
    targetUnitId: text('target_unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'cascade' }),
    sku: text('sku').notNull(),
    tier: integer('tier').notNull(),
    bountyInr: integer('bounty_inr').notNull(),
    status: text('status', {
      enum: ['SENT', 'CONFIRMED', 'DECLINED', 'EXPIRED'],
    })
      .default('SENT')
      .notNull(),
    partCondition: text('part_condition', {
      enum: ['NEW_WITH_PAPERS', 'USED_NO_PAPERS'],
    })
      .default('NEW_WITH_PAPERS')
      .notNull(),
    provenanceNote: text('provenance_note'),
    verificationPhotoUrl: text('verification_photo_url'),
    respondedAt: timestamp('responded_at', { precision: 6, withTimezone: true }),
    expiresAt: timestamp('expires_at', { precision: 6, withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('pings_crisis_idx').on(table.crisisId),
    index('pings_target_unit_idx').on(table.targetUnitId),
  ]
).enableRLS()

export const swaps = pgTable(
  'swaps',
  {
    id: text('id').primaryKey(),
    crisisId: text('crisis_id')
      .notNull()
      .references(() => crisisRequests.id, { onDelete: 'cascade' }),
    pingId: text('ping_id')
      .notNull()
      .references(() => pings.id, { onDelete: 'cascade' }),
    borrowerUnitId: text('borrower_unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'cascade' }),
    lenderUnitId: text('lender_unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'cascade' }),
    sku: text('sku').notNull(),
    tier: integer('tier').notNull(),
    partMrpInr: integer('part_mrp_inr').notNull(),
    urgencyBountyInr: integer('urgency_bounty_inr').notNull(),
    totalEscrowInr: integer('total_escrow_inr').notNull(),
    status: text('status', {
      enum: [
        'OPEN',
        'PINGING',
        'CONFIRMED',
        'ESCROW_LOCKED',
        'RGP_ISSUED',
        'BRIDGE_ACTIVE',
        'REJECTED_UNSAFE',
        'DISPUTED_FAILED',
        'RESTOCK_ORDERED',
        'COMPLETED',
        'CANCELLED',
      ],
    })
      .default('CONFIRMED')
      .notNull(),
    partCondition: text('part_condition', {
      enum: ['NEW_WITH_PAPERS', 'USED_NO_PAPERS'],
    })
      .default('NEW_WITH_PAPERS')
      .notNull(),
    provenanceNote: text('provenance_note'),
    machineRiskExposureInr: integer('machine_risk_exposure_inr').default(2500000).notNull(),
    highMachineRiskWarning: boolean('high_machine_risk_warning').default(false).notNull(),
    inspectionStatus: text('inspection_status', {
      enum: ['NOT_REQUIRED', 'PENDING_QUARANTINE', 'PASSED_BRIDGE', 'REJECTED_UNSAFE'],
    })
      .default('NOT_REQUIRED')
      .notNull(),
    inspectionResult: jsonb('inspection_result').$type<InspectionResult | null>(),
    burnInStatus: text('burn_in_status', {
      enum: ['NONE', 'HOLD_24H_ACTIVE', 'RELEASED_SAFE', 'FAILED_VOIDED'],
    })
      .default('NONE')
      .notNull(),
    burnInEndsAt: timestamp('burn_in_ends_at', { precision: 6, withTimezone: true }),
    paymentStatus: text('payment_status', {
      enum: ['PENDING', 'AUTHORIZED', 'CAPTURED', 'SIMULATED', 'VOIDED_REFUNDED'],
    })
      .default('SIMULATED')
      .notNull(),
    razorpayPaymentId: text('razorpay_payment_id'),
    razorpayRefundId: text('razorpay_refund_id'),
    revertMode: text('revert_mode', {
      enum: ['REFUNDED', 'AUTH_VOIDED', 'SIMULATED_VOID'],
    }),
    bridgeInsuranceOptIn: boolean('bridge_insurance_opt_in').default(false).notNull(),
    bridgeInsuranceFeeInr: integer('bridge_insurance_fee_inr').default(0).notNull(),
    bridgeCoverCapInr: integer('bridge_cover_cap_inr').default(0).notNull(),
    escrowBreakdown: jsonb('escrow_breakdown').$type<EscrowBreakdown | null>(),
    misrepresentationPenaltyInr: integer('misrepresentation_penalty_inr').default(0).notNull(),
    damageClaim: jsonb('damage_claim').$type<DamageClaimPacket | null>(),
    deliveryOtp: varchar('delivery_otp', { length: 16 }),
    deliveredAt: timestamp('delivered_at', { precision: 6, withTimezone: true }),
    restockPoNumber: text('restock_po_number'),
    restockEtaHours: integer('restock_eta_hours'),
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { precision: 6, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('swaps_crisis_idx').on(table.crisisId)]
).enableRLS()

export const gatePasses = pgTable(
  'gate_passes',
  {
    id: text('id').primaryKey(),
    swapId: text('swap_id')
      .notNull()
      .references(() => swaps.id, { onDelete: 'cascade' }),
    rgpNumber: text('rgp_number').notNull().unique(),
    fromUnitId: text('from_unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'cascade' }),
    fromUnitName: text('from_unit_name').notNull(),
    fromGstin: varchar('from_gstin', { length: 15 }).notNull(),
    toUnitId: text('to_unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'cascade' }),
    toUnitName: text('to_unit_name').notNull(),
    toGstin: varchar('to_gstin', { length: 15 }).notNull(),
    sku: text('sku').notNull(),
    partName: text('part_name').notNull(),
    quantity: integer('quantity').default(1).notNull(),
    qrPayload: text('qr_payload').notNull(),
    signatureToken: text('signature_token').notNull(),
    status: text('status', {
      enum: ['ACTIVE', 'VERIFIED_EXIT', 'EXPIRED', 'REVOKED'],
    })
      .default('ACTIVE')
      .notNull(),
    issuedAt: timestamp('issued_at', { precision: 6, withTimezone: true }).defaultNow().notNull(),
    verifiedAt: timestamp('verified_at', { precision: 6, withTimezone: true }),
  },
  (table) => [index('gate_passes_swap_idx').on(table.swapId)]
).enableRLS()

export const clusterPools = pgTable(
  'cluster_pools',
  {
    id: text('id').primaryKey(),
    zone: text('zone', {
      enum: ['HINGNA_MIDC', 'BUTIBORI_MIDC', 'MIHAN'],
    }).notNull(),
    sku: text('sku').notNull(),
    partName: text('part_name').notNull(),
    category: text('category', {
      enum: [
        'BEARING',
        'V_BELT',
        'PROXIMITY_SENSOR',
        'SOLENOID_VALVE',
        'VFD_DRIVE',
        'HYDRAULIC_VALVE',
        'OTHER',
      ],
    }).notNull(),
    affectedUnitsCount: integer('affected_units_count').notNull(),
    breakdownsLast90Days: integer('breakdowns_last_90_days').notNull(),
    unitCostInr: integer('unit_cost_inr').notNull(),
    perUnitContributionInr: integer('per_unit_contribution_inr').notNull(),
    anchorDealerUnitId: text('anchor_dealer_unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'cascade' }),
    anchorDealerName: text('anchor_dealer_name').notNull(),
    estimatedDispatchMinutes: integer('estimated_dispatch_minutes').default(20).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
  },
  (table) => [index('cluster_pools_zone_idx').on(table.zone)]
).enableRLS()

export const skuEquivalentSuggestions = pgTable(
  'sku_equivalent_suggestions',
  {
    id: text('id').primaryKey(),
    swapId: text('swap_id')
      .notNull()
      .references(() => swaps.id, { onDelete: 'cascade' }),
    primarySku: text('primary_sku').notNull(),
    equivalentSku: text('equivalent_sku').notNull(),
    primaryBrand: text('primary_brand').notNull(),
    equivalentBrand: text('equivalent_brand').notNull(),
    category: text('category', {
      enum: [
        'BEARING',
        'V_BELT',
        'PROXIMITY_SENSOR',
        'SOLENOID_VALVE',
        'VFD_DRIVE',
        'HYDRAULIC_VALVE',
        'OTHER',
      ],
    }).notNull(),
    specs: jsonb('specs').$type<Record<string, string | number>>().notNull(),
    compatibilityScore: doublePrecision('compatibility_score').default(0.88).notNull(),
    notes: text('notes').notNull(),
    status: text('status', { enum: ['PENDING', 'APPROVED', 'REJECTED'] })
      .default('PENDING')
      .notNull(),
    createdAt: timestamp('created_at', { precision: 6, withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('sku_equiv_suggestions_swap_idx').on(table.swapId)]
).enableRLS()
