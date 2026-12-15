import { decryptString, decryptUint8Array, encryptString } from '../../../crypto';
import { LUMO_GPG_PUB_KEY } from '../../../keys';
import type { WireImage } from '../../../types-api';
import type { RequestEncryptionParams } from './encryptionParams';
import type { EncryptedTurn, Turn } from './types';

// Default Lumo public key (uses production key or custom key from LUMO_PUB_KEY_PATH env var)
export const DEFAULT_LUMO_PUB_KEY = LUMO_GPG_PUB_KEY;

export { decryptString, decryptUint8Array, encryptString };

/** Base64 -> bytes (Node Buffer, no atob dependency). */
function base64StringToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
    const buf = Buffer.from(base64, "base64");
    const out = new Uint8Array(new ArrayBuffer(buf.length));
    out.set(buf);
    return out;
}

/**
 * Encrypt one conversation turn for U2L encryption
 */
async function encryptTurn(turn: Turn, encryption: RequestEncryptionParams) {
    const content = turn.content ?? '';
    const contentPromise = encryption.encryptString(content);

    // Encrypt images (if any) in parallel with the text.
    const imagePromises = turn.images?.map((image) => encryptImage(image, encryption)) || [];

    const encryptedTurn: EncryptedTurn = {
        ...turn,
        content: await contentPromise,
        images: await Promise.all(imagePromises),
        encrypted: true,
    };
    return encryptedTurn;
}

/**
 * Encrypt all conversation turns for U2L encryption
 */
export async function encryptTurns(turns: Turn[], encryption: RequestEncryptionParams): Promise<EncryptedTurn[]> {
    return Promise.all(turns.map((turn) => encryptTurn(turn, encryption)));
}

/** Encrypt one image's base64 bytes with the request key + request AD. */
async function encryptImage(image: WireImage, encryption: RequestEncryptionParams) {
    if (image.encrypted) return image;
    const data = base64StringToUint8Array(image.data);
    const encryptedData = await encryption.encryptUint8Array(data);
    return {
        ...image,
        data: encryptedData,
        encrypted: true,
    };
}
