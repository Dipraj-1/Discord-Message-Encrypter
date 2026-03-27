import { definePluginSettings } from "@utils/types";
import { showToast, Toasts } from "@utils/toasts";
import { openModal, ModalRoot, ModalHeader, ModalContent, ModalFooter } from "@utils/modal";
import { NavContextMenuPatchCallback, addContextMenuPatch, removeContextMenuPatch } from "@api/ContextMenu";
import { addMessageAccessory, removeMessageAccessory } from "@api/MessageAccessories";
import { MessageActions, SelectedChannelStore } from "@webpack/common";
import { Forms, Button, TextInput, TextArea, Menu } from "@webpack/common";
import { useState } from "@webpack/common";
import definePlugin, { OptionType } from "@utils/types";

// ─── Crypto Helpers ───────────────────────────────────────────────────────────

const Crypto = window.crypto.subtle;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function deriveKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
    const keyMaterial = await Crypto.importKey(
        "raw",
        encoder.encode(password),
        "PBKDF2",
        false,
        ["deriveKey"]
    );
    return Crypto.deriveKey(
        { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
        keyMaterial,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
    );
}

async function encryptMessage(text: string, password: string): Promise<string> {
    const salt = window.crypto.getRandomValues(new Uint8Array(16));
    const iv   = window.crypto.getRandomValues(new Uint8Array(12));
    const key  = await deriveKey(password, salt);

    const encrypted = await Crypto.encrypt(
        { name: "AES-GCM", iv },
        key,
        encoder.encode(text)
    );

    const combined = new Uint8Array(salt.length + iv.length + encrypted.byteLength);
    combined.set(salt, 0);
    combined.set(iv, salt.length);
    combined.set(new Uint8Array(encrypted), salt.length + iv.length);

    return btoa(String.fromCharCode(...combined));
}

async function decryptMessage(encryptedB64: string, password: string): Promise<string | null> {
    try {
        const combined    = Uint8Array.from(atob(encryptedB64), c => c.charCodeAt(0));
        const salt        = combined.slice(0, 16);
        const iv          = combined.slice(16, 28);
        const ciphertext  = combined.slice(28);
        const key         = await deriveKey(password, salt);
        const decrypted   = await Crypto.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
        return decoder.decode(decrypted);
    } catch {
        return null;
    }
}

// ─── Plugin Settings ──────────────────────────────────────────────────────────

const settings = definePluginSettings({
    defaultKey: {
        type: OptionType.STRING,
        description: "Default encryption key (pre-fills the modal)",
        default: ""
    }
});

// ─── Encrypt Modal ────────────────────────────────────────────────────────────

interface EncryptModalProps {
    onClose: () => void;
}

function EncryptModal({ onClose }: EncryptModalProps): JSX.Element {
    const [key, setKey]   = useState<string>(settings.store.defaultKey ?? "");
    const [text, setText] = useState<string>("");

    const handleSend = async (): Promise<void> => {
        if (!key.trim() || !text.trim()) {
            showToast("Key and message are required!", Toasts.Type.FAILURE);
            return;
        }
        try {
            const encrypted    = await encryptMessage(text.trim(), key.trim());
            const finalMessage = `\`\`\`\n🔒 [ENCRYPTED] ${encrypted}\n\`\`\``;
            const channelId    = SelectedChannelStore.getChannelId();
            if (!channelId) return;

            await MessageActions.sendMessage(channelId, { content: finalMessage });
            showToast("🔒 Encrypted message sent!", Toasts.Type.SUCCESS);
            onClose();
        } catch {
            showToast("Encryption failed", Toasts.Type.FAILURE);
        }
    };

    return (
        <ModalRoot onClose={onClose}>
            <ModalHeader>🔒 Encrypt &amp; Send Message</ModalHeader>
            <ModalContent style={{ padding: "16px", display: "flex", flexDirection: "column", gap: "12px" }}>
                <Forms.FormTitle>Shared Secret Key</Forms.FormTitle>
                <TextInput
                    placeholder="Encryption key (shared secret)"
                    value={key}
                    onChange={setKey}
                />
                <Forms.FormTitle>Message</Forms.FormTitle>
                <TextArea
                    placeholder="Type your secret message here..."
                    value={text}
                    onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setText(e.target.value)}
                    rows={5}
                />
            </ModalContent>
            <ModalFooter>
                <Button onClick={handleSend}>Encrypt &amp; Send</Button>
                <Button look={Button.Looks.LINK} onClick={onClose}>Cancel</Button>
            </ModalFooter>
        </ModalRoot>
    );
}

// ─── Context Menu Patch ───────────────────────────────────────────────────────

const ENCRYPTED_REGEX = /🔒 \[ENCRYPTED\] ([\s\S]+?)(?:\n```|$)/;

const contextMenuPatch: NavContextMenuPatchCallback = (children, { message }) => {
    if (!message?.content?.includes("🔒 [ENCRYPTED]")) return;

    children.push(
        <Menu.MenuItem
            id="decrypt-message"
            label="🔓 Decrypt Message"
            action={async () => {
                const match = message.content.match(ENCRYPTED_REGEX);
                if (!match) {
                    showToast("Invalid encrypted format", Toasts.Type.FAILURE);
                    return;
                }

                const key = prompt("Enter the decryption key:");
                if (!key) return;

                const result = await decryptMessage(match[1].trim(), key);
                if (result) {
                    await navigator.clipboard.writeText(result);
                    showToast(
                        `✅ Decrypted & copied: ${result.slice(0, 50)}${result.length > 50 ? "…" : ""}`,
                        Toasts.Type.SUCCESS
                    );
                } else {
                    showToast("❌ Wrong key or corrupted message", Toasts.Type.FAILURE);
                }
            }}
        />
    );
};

// ─── Message Accessory ────────────────────────────────────────────────────────

function EncryptedAccessory(): JSX.Element {
    return (
        <div style={{ color: "#ffaa00", fontSize: "13px", marginTop: "4px" }}>
            🔒 Encrypted message — right-click to decrypt
        </div>
    );
}

// ─── Plugin Export ────────────────────────────────────────────────────────────

export default definePlugin({
    name: "MessageEncryptor",
    description: "Send AES-GCM encrypted messages over Discord. Right-click an encrypted message to decrypt it.",
    authors: [
        { name: "Dipraj", id: 1407738161471422495n } // ← Replace 0n with your real Discord user ID (BigInt)
    ],
    settings,

    start(): void {
        addContextMenuPatch("message", contextMenuPatch);
        addMessageAccessory("encryptedMessage", message => {
            if (!message.content?.includes("🔒 [ENCRYPTED]")) return null;
            return <EncryptedAccessory />;
        });
    },

    stop(): void {
        removeContextMenuPatch("message", contextMenuPatch);
        removeMessageAccessory("encryptedMessage");
    },

    openEncryptModal(): void {
        openModal(props => <EncryptModal onClose={props.onClose} />);
    },

    commands: [
        {
            name: "encrypt",
            description: "Encrypt and send a secret message",
            options: [
                { name: "key",     description: "Shared encryption key", required: true, type: 3 },
                { name: "message", description: "The secret message",    required: true, type: 3 }
            ],
            execute: async (opts: Array<{ name: string; value: string; }>) => {
                const key  = opts.find(o => o.name === "key")?.value;
                const text = opts.find(o => o.name === "message")?.value;

                if (!key || !text) return { content: "Missing key or message." };

                try {
                    const encrypted = await encryptMessage(text, key);
                    const channelId = SelectedChannelStore.getChannelId();
                    if (channelId) {
                        await MessageActions.sendMessage(channelId, {
                            content: `\`\`\`\n🔒 [ENCRYPTED] ${encrypted}\n\`\`\``
                        });
                    }
                    return { content: "🔒 Encrypted message sent!" };
                } catch {
                    return { content: "❌ Encryption failed." };
                }
            }
        }
    ]
});
