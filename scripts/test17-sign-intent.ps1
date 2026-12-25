# Fail-closed skeleton for elevated owner-local Test17 Ed25519 detached signing.
#
# Separation of duties:
#   1. Non-elevated build:   `npm run build:win:test17` (ordinary user; never elevated)
#   2. Non-elevated verify:  `scripts/release-owner-preview-preflight.cjs`,
#                            `scripts/release-package-evidence.cjs`,
#                            `scripts/verify-release-blockmap.py`,
#                            `scripts/verify-windows-candidate.cjs`
#   3. Elevated signing:     THIS SCRIPT (skeleton only — requires separate review,
#                            explicit `-ConfirmEpochAdvance`, and owner UAC).
#                            Signs detached Ed25519 evidence payloads:
#                              - build-intent
#                              - promotion
#                              - installed
#                            NOTE: Detached local Ed25519 signatures are strictly
#                            separate from Windows Authenticode code signing.
#                            Authenticode signing must be performed independently
#                            using an approved code-signing certificate.
#
# This skeleton NEVER modifies the disabled trust anchor, NEVER reads private keys,
# and ALWAYS refuses to run without explicit owner confirmation flags.
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('build-intent', 'promotion', 'installed')]
  [string]$Kind,

  [Parameter(Mandatory = $true)]
  [ValidatePattern('^S-1-(?:[0-9]+-)+[0-9]+$')]
  [string]$OwnerSid,

  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[a-f0-9]{64}$')]
  [string]$ExpectedAnchorFingerprint,

  [Parameter(Mandatory = $true)]
  [string]$PayloadPath,

  [Parameter(Mandatory = $true)]
  [string]$OutputPath,

  [switch]$ConfirmEpochAdvance
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Fail-closed gate: refuse unless explicit epoch advance confirmation is supplied.
if (-not $ConfirmEpochAdvance) {
  throw 'Refused: -ConfirmEpochAdvance is required before any Test17 signing or epoch advance.'
}

# Validate explicit owner inputs before any further check.
if ([string]::IsNullOrWhiteSpace($PayloadPath) -or -not (Test-Path -LiteralPath $PayloadPath -PathType Leaf)) {
  throw 'Refused: valid -PayloadPath file is required.'
}
if ([string]::IsNullOrWhiteSpace($OutputPath)) {
  throw 'Refused: valid -OutputPath is required.'
}

# Fail-closed: this script is intentionally a reviewed skeleton and does not yet
# access C:\ProgramData\AiMagicFlow-Test17-Trust\private\local-signing-key.pkcs8
# or mutate HKLM:\SOFTWARE\AiMagicFlow-Test17-OwnerPreview.
throw ("Skeleton only: elevated Ed25519 detached signing for '$Kind' is not enabled. " +
       "Detached local Ed25519 proofs are separate from Windows Authenticode signing.")
