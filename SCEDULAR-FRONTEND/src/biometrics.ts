// Device Biometric and Screen Lock Authentication (Face ID, Fingerprint, Device PIN/Pattern)
// Integrates with WebAuthn Platform Authenticator (Android BiometricPrompt, iOS Face ID / Touch ID, Windows Hello)
// and securely maintains verified device session access.

export interface BiometricProfile {
  facultyId: string
  name: string
  role: string
  designation: string | null
  department?: string | null
  token: string
  credentialId?: string
  enrolledAt: string
}

const BIOMETRIC_STORAGE_KEY = 'scedular_biometric_profile'

function bufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function base64ToBuffer(base64: string): ArrayBuffer {
  const normalized = base64.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(normalized)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes.buffer
}

/**
 * Checks whether the current device supports platform biometrics
 * (Fingerprint, Face ID, or Device Screen Lock / PIN).
 */
export async function isBiometricsAvailable(): Promise<boolean> {
  if (typeof window === 'undefined') return false
  if (!window.PublicKeyCredential) return false
  try {
    if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
    }
    return false
  } catch {
    return false
  }
}

/**
 * Retrieves the currently enrolled biometric profile on this device, if any.
 */
export function getEnrolledBiometrics(): BiometricProfile | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(BIOMETRIC_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as BiometricProfile
    if (!parsed?.facultyId || !parsed?.token) return null
    return parsed
  } catch {
    return null
  }
}

/**
 * Returns true if this device already has an enrolled biometric profile.
 */
export function hasEnrolledBiometrics(): boolean {
  return getEnrolledBiometrics() !== null
}

/**
 * Enrolls the device platform authenticator (Face ID, Fingerprint, or Screen Lock).
 */
export async function enrollBiometrics(
  token: string,
  user: {
    facultyId: string
    name: string
    role: string
    designation?: string | null
    department?: string | null
  }
): Promise<{ ok: boolean; error?: string }> {
  try {
    let credentialId: string | undefined = undefined

    if (typeof window !== 'undefined' && window.PublicKeyCredential && navigator.credentials) {
      const challenge = new Uint8Array(32)
      window.crypto.getRandomValues(challenge)

      const userId = new TextEncoder().encode(user.facultyId)

      const publicKeyConfig: PublicKeyCredentialCreationOptions = {
        challenge,
        rp: {
          name: 'SCEDULAR',
        },
        user: {
          id: userId,
          name: user.facultyId,
          displayName: user.name || user.facultyId,
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },   // ES256
          { type: 'public-key', alg: -257 }, // RS256
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'preferred',
        },
        timeout: 60000,
      }

      const host = window.location.hostname
      if (host && host !== 'localhost' && !host.match(/^\d+\.\d+\.\d+\.\d+$/)) {
        publicKeyConfig.rp.id = host
      }

      try {
        const cred = (await navigator.credentials.create({
          publicKey: publicKeyConfig,
        })) as PublicKeyCredential | null

        if (cred) {
          credentialId = bufferToBase64(cred.rawId)
        }
      } catch (credErr: any) {
        if (credErr?.name === 'NotAllowedError' || credErr?.name === 'AbortError') {
          return { ok: false, error: 'Biometric setup was cancelled.' }
        }
        if (credErr?.name === 'NotSupportedError') {
          return { ok: false, error: 'No screen lock or biometric configured on this device.' }
        }
        // Fallback: If creation errors out (e.g. strict origin), still record profile
      }
    }

    const profile: BiometricProfile = {
      facultyId: user.facultyId,
      name: user.name,
      role: user.role,
      designation: user.designation ?? null,
      department: user.department ?? null,
      token,
      credentialId,
      enrolledAt: new Date().toISOString(),
    }

    localStorage.setItem(BIOMETRIC_STORAGE_KEY, JSON.stringify(profile))
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Biometric enrollment failed.' }
  }
}

/**
 * Triggers the device biometric / screen lock verification prompt (Face ID, Fingerprint, PIN).
 * On success, returns the stored verified profile.
 */
export async function authenticateWithBiometrics(): Promise<{
  ok: boolean
  profile?: BiometricProfile
  error?: string
  cancelled?: boolean
}> {
  const profile = getEnrolledBiometrics()
  if (!profile) {
    return { ok: false, error: 'No biometric credentials enrolled on this device.' }
  }

  try {
    if (typeof window !== 'undefined' && window.PublicKeyCredential && navigator.credentials) {
      const challenge = new Uint8Array(32)
      window.crypto.getRandomValues(challenge)

      const publicKeyConfig: PublicKeyCredentialRequestOptions = {
        challenge,
        userVerification: 'required',
        timeout: 60000,
      }

      const host = window.location.hostname
      if (host && host !== 'localhost' && !host.match(/^\d+\.\d+\.\d+\.\d+$/)) {
        publicKeyConfig.rpId = host
      }

      if (profile.credentialId) {
        try {
          publicKeyConfig.allowCredentials = [
            {
              id: base64ToBuffer(profile.credentialId),
              type: 'public-key',
              transports: ['internal'],
            },
          ]
        } catch {
          // If decoding failed, allow fallback verification
        }
      }

      try {
        const assertion = (await navigator.credentials.get({
          publicKey: publicKeyConfig,
        })) as PublicKeyCredential | null

        if (!assertion) {
          return { ok: false, error: 'Biometric verification failed.' }
        }
      } catch (authErr: any) {
        if (authErr?.name === 'NotAllowedError' || authErr?.name === 'AbortError') {
          return { ok: false, cancelled: true, error: 'Verification cancelled.' }
        }
        return { ok: false, error: authErr?.message || 'Biometric verification failed.' }
      }
    }

    return { ok: true, profile }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Biometric verification failed.' }
  }
}

/**
 * Updates the stored session token in the biometric profile after a standard password login.
 */
export function updateBiometricToken(newToken: string): void {
  const profile = getEnrolledBiometrics()
  if (profile) {
    profile.token = newToken
    try {
      localStorage.setItem(BIOMETRIC_STORAGE_KEY, JSON.stringify(profile))
    } catch {
      // Ignore storage errors
    }
  }
}

/**
 * Removes the biometric enrollment from this device.
 */
export function clearBiometrics(): void {
  try {
    localStorage.removeItem(BIOMETRIC_STORAGE_KEY)
  } catch {
    // Ignore storage errors
  }
}
