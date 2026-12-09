// Rogue Infrastructure: Zcash jobs that are valid after NU5 / NU6.x / NU7 (v5/v6 coinbase, ZIP 244 txids,
// ZIP 221/244 block commitments, ZIP 235 fee split, NU6 lockbox + funding streams).
//
// Stock Miningcore builds its own pre-NU5 v4 coinbase from getblocksubsidy and an 80/20 split. Since NU7 (ZIP 2003)
// v4 transactions are invalid, and since NU5 the header commitment covers the coinbase auth digest, so any
// self-built coinbase breaks the block. Zebra already builds a correct coinbase (miner_address = pool address) and
// the matching header roots; this job uses them verbatim. Equihash miners vary only the 32-byte header nonce
// (extranonce1 + extranonce2), never the coinbase, so one coinbase per template is all we need.
using System;
using System.Collections.Generic;
using System.Linq;
using Miningcore.Blockchain.Equihash.DaemonResponses;
using Miningcore.Configuration;
using Miningcore.Contracts;
using Miningcore.Crypto.Hashing.Equihash;
using Miningcore.Extensions;
using Miningcore.Time;
using Miningcore.Util;
using NBitcoin;
using NBitcoin.DataEncoders;
using Newtonsoft.Json;

namespace Miningcore.Blockchain.Equihash.DaemonResponses
{
    public class EquihashDefaultRoots
    {
        [JsonProperty("merkleroot")] public string MerkleRoot { get; set; }
        [JsonProperty("chainhistoryroot")] public string ChainHistoryRoot { get; set; }
        [JsonProperty("authdataroot")] public string AuthDataRoot { get; set; }
        [JsonProperty("blockcommitmentshash")] public string BlockCommitmentsHash { get; set; }
    }
}

namespace Miningcore.Blockchain.Equihash
{
    public class RogueZebraEquihashJob : EquihashJob
    {
        public static bool HasNodeCoinbase(EquihashBlockTemplate t) =>
            !string.IsNullOrEmpty(t?.CoinbaseTx?.Data) && !string.IsNullOrEmpty(t.CoinbaseTx.Hash);

        // block commitments hash, display (RPC) byte order, as Zebra returns it
        protected string blockCommitmentsHex;
        public bool UsesNodeCoinbase { get; private set; }
        public long PoolRewardZat => rewardToPool?.Satoshi ?? 0;

        public override void Init(EquihashBlockTemplate blockTemplate, string jobId,
            PoolConfig poolConfig, ClusterConfig clusterConfig, IMasterClock clock,
            IDestination poolAddressDestination, Network network,
            EquihashSolver solver)
        {
            if(!HasNodeCoinbase(blockTemplate))
            {
                // not Zebra (or an old node): keep stock behaviour
                base.Init(blockTemplate, jobId, poolConfig, clusterConfig, clock, poolAddressDestination, network, solver);
                return;
            }

            Contract.RequiresNonNull(blockTemplate);
            Contract.RequiresNonNull(poolConfig);
            Contract.RequiresNonNull(clusterConfig);
            Contract.RequiresNonNull(clock);
            Contract.RequiresNonNull(poolAddressDestination);
            Contract.RequiresNonNull(solver);
            Contract.Requires<ArgumentException>(!string.IsNullOrEmpty(jobId));

            UsesNodeCoinbase = true;
            this.clock = clock;
            this.poolAddressDestination = poolAddressDestination;
            coin = poolConfig.Template.As<EquihashCoinTemplate>();
            networkParams = coin.GetNetwork(network.ChainName);
            this.network = network;
            this.solver = solver;
            BlockTemplate = blockTemplate;
            JobId = jobId;

            if(!string.IsNullOrEmpty(BlockTemplate.Target))
                blockTargetValue = new uint256(BlockTemplate.Target);
            else
                blockTargetValue = new Target(BlockTemplate.Bits.HexToByteArray()).ToUInt256();

            Difficulty = (double) new BigRational(networkParams.Diff1BValue, BlockTemplate.Target.HexToReverseByteArray().AsSpan().ToBigInteger());

            previousBlockHashReversedHex = BlockTemplate.PreviousBlockhash.HexToByteArray().ReverseInPlace().ToHexString();

            // coinbase: verbatim from the node. Its txid (ZIP 244 for v5/v6) comes from the node, it is NOT sha256d(data).
            coinbaseInitial = BlockTemplate.CoinbaseTx.Data.HexToByteArray();
            coinbaseInitialHash = BlockTemplate.CoinbaseTx.Hash.HexToReverseByteArray();

            // what the block pays the pool = coinbase outputs to the pool script (subsidy share + ZIP 235 40% of fees)
            var poolScript = poolAddressDestination.ScriptPubKey.ToBytes(true);
            var poolZat = SumOutputsToScript(coinbaseInitial, poolScript);
            if(poolZat <= 0)
                throw new Exception("Rogue: node coinbase pays nothing to the pool address - set zebrad [mining] miner_address to the pool address (" + poolAddressDestination + ")");
            rewardToPool = new Money(poolZat, MoneyUnit.Satoshi);
            blockReward = poolZat;
            rewardFees = BlockTemplate.Transactions?.Sum(x => x.Fee) ?? 0;

            // merkle root over txids (coinbase first), cross-checked against the node's default root
            var txHashes = new List<uint256> { new(coinbaseInitialHash) };
            txHashes.AddRange((BlockTemplate.Transactions ?? Array.Empty<Bitcoin.DaemonResponses.BitcoinBlockTransaction>())
                .Select(tx => new uint256(tx.Hash.HexToReverseByteArray())));
            merkleRoot = MerkleNode.GetRoot(txHashes).Hash.ToBytes(); // header (internal) byte order
            merkleRootReversed = merkleRoot;
            merkleRootReversedHex = merkleRoot.ToHexString();

            var nodeRoot = BlockTemplate.DefaultRoots?.MerkleRoot;
            if(!string.IsNullOrEmpty(nodeRoot) &&
               nodeRoot.HexToReverseByteArray().ToHexString() != merkleRootReversedHex &&
               nodeRoot != merkleRootReversedHex)
                throw new Exception($"Rogue: merkle root mismatch (node {nodeRoot}, computed {merkleRoot.ToNewReverseArray().ToHexString()})");

            // header commitment field (hashBlockCommitments since NU5). Zebra: blockcommitmentshash == defaultroots.blockcommitmentshash == finalsaplingroothash
            blockCommitmentsHex = BlockTemplate.BlockCommitmentsHash ?? BlockTemplate.DefaultRoots?.BlockCommitmentsHash ?? BlockTemplate.FinalSaplingRootHash;
            if(string.IsNullOrEmpty(blockCommitmentsHex) || blockCommitmentsHex.Length != 64)
                throw new Exception("Rogue: block template has no blockcommitmentshash");

            jobParams = new object[]
            {
                JobId,
                BlockTemplate.Version.ReverseByteOrder().ToStringHex8(),
                previousBlockHashReversedHex,
                merkleRootReversedHex,
                blockCommitmentsHex.HexToReverseByteArray().ToHexString(),
                BlockTemplate.CurTime.ReverseByteOrder().ToStringHex8(),
                BlockTemplate.Bits.HexToReverseByteArray().ToHexString(),
                false
            };
        }

        protected override byte[] SerializeHeader(uint nTime, string nonce)
        {
            if(!UsesNodeCoinbase)
                return base.SerializeHeader(nTime, nonce);

            var blockHeader = new EquihashBlockHeader
            {
                Version = (int) BlockTemplate.Version,
                Bits = new Target(Encoders.Hex.DecodeData(BlockTemplate.Bits)),
                HashPrevBlock = uint256.Parse(BlockTemplate.PreviousBlockhash),
                HashMerkleRoot = new uint256(merkleRoot),
                HashReserved = blockCommitmentsHex.HexToReverseByteArray(),
                NTime = nTime,
                Nonce = nonce
            };

            return blockHeader.ToBytes();
        }

        /// Block with a zero nonce and an all-zero solution, for Zebra's getblocktemplate "proposal" mode,
        /// which checks everything except proof of work. Used as a live preflight.
        public string BuildProposalHex()
        {
            var header = SerializeHeader(BlockTemplate.CurTime, new string('0', 64));
            var solution = new byte[networkParams.SolutionPreambleSize + networkParams.SolutionSize];
            var preamble = networkParams.SolutionSize < 0xfd ? new[] { (byte) networkParams.SolutionSize } :
                new byte[] { 0xfd, (byte) (networkParams.SolutionSize & 0xff), (byte) (networkParams.SolutionSize >> 8) };
            Array.Copy(preamble, solution, Math.Min(preamble.Length, networkParams.SolutionPreambleSize));
            return SerializeBlock(header, coinbaseInitial, solution).ToHexString();
        }

        /// Sum of transparent outputs paying exactly 'script' (format-agnostic scan for value || compactsize(len) || script).
        public static long SumOutputsToScript(byte[] tx, byte[] script)
        {
            long sum = 0;
            if(script.Length >= 0xfd) return 0;
            for(var i = 8; i + 1 + script.Length <= tx.Length; i++)
            {
                if(tx[i] != script.Length) continue;
                var match = true;
                for(var j = 0; j < script.Length && match; j++)
                    match = tx[i + 1 + j] == script[j];
                if(!match) continue;
                var v = BitConverter.ToInt64(tx, i - 8);
                if(v > 0 && v <= 21_000_000L * 100_000_000L)
                {
                    sum += v;
                    i += script.Length;
                }
            }
            return sum;
        }
    }
}
