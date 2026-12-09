# Rogue NU7 patch (r2): Zebra-built coinbase + header roots for ZEC jobs, plus a live block-proposal preflight.
# Rogue r3: the Zcash z-address check only applies when the pool's own Miningcore payment processing is enabled.
import sys, pathlib
root = pathlib.Path(sys.argv[1])  # .../src/Miningcore

def edit(rel, pairs):
    p = root / rel; s = p.read_text()
    for old, new in pairs:
        assert s.count(old) == 1, f"{rel}: anchor not found once: {old[:60]!r}"
        s = s.replace(old, new, 1)
    p.write_text(s); print("patched", rel)

edit("Blockchain/Equihash/DaemonResponses/GetBlockTemplateResponse.cs", [(
    '    [JsonProperty("finalsaplingroothash")]\n    public string FinalSaplingRootHash { get; set; }\n',
    '    [JsonProperty("finalsaplingroothash")]\n    public string FinalSaplingRootHash { get; set; }\n\n'
    '    // Rogue NU7: Zebra header roots (display byte order)\n'
    '    [JsonProperty("blockcommitmentshash")]\n    public string BlockCommitmentsHash { get; set; }\n\n'
    '    [JsonProperty("defaultroots")]\n    public EquihashDefaultRoots DefaultRoots { get; set; }\n')])

edit("Blockchain/Equihash/EquihashJobManager.cs", [
    ("        return new EquihashJob();\n    }\n",
     "        // Rogue NU7: ZEC jobs use the node-built coinbase and header roots (falls back to stock if the node sends none)\n"
     "        if(coin.Symbol == \"ZEC\")\n            return new RogueZebraEquihashJob();\n\n"
     "        return new EquihashJob();\n    }\n\n"
     "    private static string rogueLastProposal;\n\n"
     "    // Rogue NU7 preflight: ask Zebra to validate our exact block layout (getblocktemplate proposal mode = every check except PoW).\n"
     "    private async Task RogueProposalCheckAsync(RogueZebraEquihashJob job, CancellationToken ct)\n"
     "    {\n"
     "        try\n"
     "        {\n"
     "            var hex = job.BuildProposalHex();\n"
     "            var res = await rpc.ExecuteAsync<Newtonsoft.Json.Linq.JToken>(logger, BitcoinCommands.GetBlockTemplate, ct, new object[] { new { mode = \"proposal\", data = hex } });\n"
     "            var verdict = res.Error != null ? \"rpc error \" + res.Error.Message :\n"
     "                (res.Response == null || res.Response.Type == Newtonsoft.Json.Linq.JTokenType.Null ? \"valid\" : res.Response.ToString());\n"
     "            if(verdict == \"valid\")\n"
     "            {\n"
     "                if(rogueLastProposal != \"valid\")\n"
     "                    logger.Info(() => $\"Rogue NU7 preflight OK: Zebra accepts our block layout at height {job.BlockTemplate.Height} (pool output {job.PoolRewardZat} zat)\");\n"
     "            }\n"
     "            else\n"
     "                logger.Error(() => $\"Rogue NU7 preflight FAILED at height {job.BlockTemplate.Height}: Zebra rejected our block proposal: {verdict}\");\n"
     "            rogueLastProposal = verdict;\n"
     "        }\n"
     "        catch(Exception ex)\n"
     "        {\n"
     "            logger.Warn(() => $\"Rogue NU7 preflight could not run: {ex.Message}\");\n"
     "        }\n"
     "    }\n"),
    ("                currentJob = job;\n",
     "                currentJob = job;\n\n"
     "                if(isNew && job is RogueZebraEquihashJob rzj && rzj.UsesNodeCoinbase)\n"
     "                    _ = RogueProposalCheckAsync(rzj, ct);\n"),
])

# Rogue r3: EquihashPool.Configure threw "Pool z-address is not configured" for every Zcash pool without extra.zAddress,
# even when Miningcore's payout processor is disabled (the Rogue pool pays out with its own signer and mines to a
# transparent t1 address). Require the z-address only when that pool's paymentProcessing.enabled is true.
edit("Blockchain/Equihash/EquihashPool.cs", [(
    '        if(pc.Template.As<EquihashCoinTemplate>().UsesZCashAddressFormat &&\n'
    '           string.IsNullOrEmpty(extraConfig?.ZAddress))\n',
    '        // Rogue r3: zAddress is only used by Miningcore\'s own Equihash payout handler, so require it only when enabled\n'
    '        if(pc.Template.As<EquihashCoinTemplate>().UsesZCashAddressFormat &&\n'
    '           pc.PaymentProcessing?.Enabled == true &&\n'
    '           string.IsNullOrEmpty(extraConfig?.ZAddress))\n')])

# Rogue r3: the decision lives in a small static helper so the regression tests can check it without
# constructing a full EquihashPool (which needs the persistence services).
edit("Blockchain/Equihash/EquihashPool.cs", [(
    '    private EquihashJobManager createEquihashExtraNonceProvider()\n',
    '    // Rogue r3: zAddress is only used by Miningcore\'s own payout handler (PayoutManager runs it only for pools\n'
    '    // with paymentProcessing.enabled), so a pool that mines to a transparent t1 address must not require it.\n'
    '    internal static bool RogueZAddressRequired(PoolConfig pc, EquihashPoolConfigExtra extraConfig)\n'
    '    {\n'
    '        return pc.Template.As<EquihashCoinTemplate>().UsesZCashAddressFormat &&\n'
    '               pc.PaymentProcessing?.Enabled == true &&\n'
    '               string.IsNullOrEmpty(extraConfig?.ZAddress);\n'
    '    }\n\n'
    '    private EquihashJobManager createEquihashExtraNonceProvider()\n'), (
    '        if(pc.Template.As<EquihashCoinTemplate>().UsesZCashAddressFormat &&\n'
    '           pc.PaymentProcessing?.Enabled == true &&\n'
    '           string.IsNullOrEmpty(extraConfig?.ZAddress))\n',
    '        if(RogueZAddressRequired(pc, extraConfig))\n')])
