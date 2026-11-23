"use client";

import { useEffect, useRef, useState } from "react";
import { getWallets } from "@wallet-standard/app";
import type {
  StandardConnectFeature,
  StandardDisconnectFeature,
  StandardEventsFeature,
} from "@wallet-standard/features";
import type {
  SolanaSignAndSendTransactionFeature,
  SolanaSignTransactionFeature,
} from "@solana/wallet-standard-features";
import bs58 from "bs58";

const mainnet = "solana:mainnet" as const;
type Wallet = ReturnType<ReturnType<typeof getWallets>["get"]>[number];
type Account = Wallet["accounts"][number];
type Features = StandardConnectFeature &
  Partial<
    StandardDisconnectFeature &
      StandardEventsFeature &
      SolanaSignTransactionFeature &
      SolanaSignAndSendTransactionFeature
  >;

function supportsDonation(wallet: Wallet) {
  return (
    wallet.chains.includes(mainnet) &&
    "standard:connect" in wallet.features &&
    ("solana:signTransaction" in wallet.features ||
      "solana:signAndSendTransaction" in wallet.features)
  );
}

function supportsAccount(account: Account) {
  return (
    account.chains.includes(mainnet) &&
    account.features.some(
      (feature) =>
        feature === "solana:signTransaction" ||
        feature === "solana:signAndSendTransaction",
    )
  );
}

export default function SolanaDonation({ recipient }: { recipient: string }) {
  const [connected, setConnected] = useState<{
    wallet: Wallet;
    account: Account;
  } | null>(null);
  const [wallets, setWallets] = useState<readonly Wallet[]>([]);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [signature, setSignature] = useState("");
  const locked = useRef(false);

  useEffect(() => {
    const registry = getWallets();
    const refresh = () => setWallets(registry.get().filter(supportsDonation));
    const offRegister = registry.on("register", refresh);
    const offUnregister = registry.on("unregister", refresh);
    refresh();
    return () => {
      offRegister();
      offUnregister();
    };
  }, []);

  useEffect(() => {
    if (!connected) return;
    const features = connected.wallet.features as Features;
    return features["standard:events"]?.on("change", ({ accounts, chains }) => {
      if (
        (accounts &&
          !accounts.some(
            (account) =>
              account.address === connected.account.address &&
              supportsAccount(account),
          )) ||
        (chains && !chains.includes(mainnet))
      ) {
        setConnected(null);
        setMessage("Wallet connection changed. Connect again before donating.");
      }
    });
  }, [connected]);

  async function connect(wallet: Wallet) {
    if (locked.current) return;
    const features = wallet.features as Features;
    locked.current = true;
    setBusy(true);
    setMessage(`Approve the connection in ${wallet.name}.`);
    try {
      const { accounts } = await features["standard:connect"].connect();
      const account = accounts.find(supportsAccount);
      if (!account) {
        setMessage(
          "This wallet did not return a Solana mainnet account that can sign transactions.",
        );
        return;
      }
      setConnected({ wallet, account });
      setMessage(
        "Wallet connected. Review the recipient and amount before donating.",
      );
    } catch {
      setMessage(
        "Wallet connection was cancelled or failed. Please try again.",
      );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!connected || locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      await (connected.wallet.features as Features)[
        "standard:disconnect"
      ]?.disconnect();
      setConnected(null);
      setMessage("Wallet disconnected.");
    } catch {
      setMessage(
        "Could not disconnect. You can disconnect this site in your wallet extension.",
      );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function donate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connected || locked.current) return;
    // Parse decimal SOL exactly: one lamport is 0.000000001 SOL.
    const value = amount.trim();
    if (!/^\d+(\.\d{1,9})?$/.test(value)) {
      setMessage("Enter a positive SOL amount with up to 9 decimal places.");
      return;
    }
    const [whole, fraction = ""] = value.split(".");
    const lamports =
      BigInt(whole) * BigInt(1_000_000_000) + BigInt(fraction.padEnd(9, "0"));
    if (lamports <= BigInt(0) || lamports > BigInt(Number.MAX_SAFE_INTEGER)) {
      setMessage("Enter a positive SOL amount within the supported range.");
      return;
    }
    locked.current = true;
    setBusy(true);
    setSignature("");
    let submitted = false;
    try {
      setMessage("Preparing a Solana mainnet transfer…");
      const { Connection, PublicKey, SystemProgram, Transaction } =
        await import("@solana/web3.js");
      const endpoint =
        process.env.NEXT_PUBLIC_SOLANA_RPC_URL ||
        "https://api.mainnet-beta.solana.com";
      const connection = new Connection(endpoint, "confirmed");
      // Refuse a misconfigured devnet/testnet endpoint rather than mislabel a donation.
      if (
        (await connection.getGenesisHash()) !==
        "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"
      ) {
        throw new Error("RPC is not Solana mainnet");
      }
      const latest = await connection.getLatestBlockhash();
      const account = connected.wallet.accounts.find(
        (account) =>
          account.address === connected.account.address &&
          supportsAccount(account),
      );
      if (!account || !supportsDonation(connected.wallet))
        throw new Error("Account changed");
      const sender = new PublicKey(account.address);
      const transaction = new Transaction({ feePayer: sender, ...latest }).add(
        SystemProgram.transfer({
          fromPubkey: sender,
          toPubkey: new PublicKey(recipient),
          lamports: Number(lamports),
        }),
      );
      setMessage(
        "Review and approve the SOL transfer in your wallet. Network fees apply.",
      );
      const features = connected.wallet.features as Features;
      const input = {
        account,
        chain: mainnet satisfies `${string}:${string}`,
        transaction: transaction.serialize({ requireAllSignatures: false }),
      };
      const signAndSend = features["solana:signAndSendTransaction"];
      const sign = features["solana:signTransaction"];
      let txSignature: string;
      if (
        signAndSend &&
        account.features.includes("solana:signAndSendTransaction")
      ) {
        const [{ signature }] = await signAndSend.signAndSendTransaction(input);
        txSignature = bs58.encode(signature);
      } else if (sign && account.features.includes("solana:signTransaction")) {
        const [{ signedTransaction }] = await sign.signTransaction(input);
        txSignature = await connection.sendRawTransaction(signedTransaction, {
          maxRetries: 3,
        });
      } else {
        throw new Error("Wallet cannot sign transactions");
      }
      submitted = true;
      setSignature(txSignature);
      setMessage("Transaction submitted. Waiting for network confirmation…");
      const result = await connection.confirmTransaction(
        { signature: txSignature, ...latest },
        "confirmed",
      );
      if (result.value.err) {
        setMessage(
          "The network reported a failed transaction. Check the explorer for details before retrying.",
        );
      } else {
        setMessage("Donation confirmed. Thank you for your support!");
      }
    } catch {
      setMessage(
        submitted
          ? "Confirmation is unavailable. Check the transaction in the explorer before sending again."
          : "Transfer was cancelled or could not be submitted. If you approved it, check your wallet history before retrying. Ensure you have enough SOL for the donation and network fees.",
      );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="extension-donation">
      <h4>Donate with a browser wallet</h4>
      <p className="payment-note">
        Connect a compatible installed wallet, then approve a SOL transfer on
        Solana mainnet. Connecting alone does not send funds.
      </p>
      {connected ? (
        <>
          <p className="wallet-status wallet-account">
            Connected to {connected.wallet.name}: {connected.account.address}
          </p>
          <form onSubmit={donate}>
            <label className="wallet-label" htmlFor="sol-donation-amount">
              Donation amount (SOL)
            </label>
            <div className="wallet-address-row">
              <input
                id="sol-donation-amount"
                className="wallet-address"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                maxLength={24}
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                disabled={busy}
                required
              />
              <button className="copy-button" type="submit" disabled={busy}>
                {busy ? "Please wait…" : "Donate SOL"}
              </button>
              <button
                className="copy-button"
                type="button"
                disabled={busy}
                onClick={disconnect}
              >
                Disconnect
              </button>
            </div>
          </form>
        </>
      ) : wallets.length ? (
        <div className="wallet-address-row">
          {wallets.map((wallet, index) => (
            <button
              key={`${wallet.name}-${index}`}
              className="copy-button"
              type="button"
              disabled={busy}
              onClick={() => connect(wallet)}
            >
              Connect {wallet.name}
            </button>
          ))}
        </div>
      ) : (
        <p className="wallet-status">
          No compatible Solana browser wallet detected. You can still copy the
          address above.
        </p>
      )}
      <p className="wallet-status" role="status" aria-live="polite">
        {message}
      </p>
      {signature && (
        <a
          className="transaction-link"
          href={`https://explorer.solana.com/tx/${signature}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          View transaction on Solana Explorer ↗
        </a>
      )}
    </div>
  );
}
