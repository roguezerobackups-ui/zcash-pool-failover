// Rogue r3 regression tests: the Zcash z-address startup check must only fire when the pool's own
// Miningcore payment processing is enabled (the Rogue pool mines to a transparent t1 address and pays
// out with its own signer, so Miningcore payment processing is off). Before r3, Miningcore crash-looped
// with "[zec1] Pool z-address is not configured" / "Cluster cannot start".
using System.Collections.Generic;
using Miningcore.Blockchain.Equihash;
using Miningcore.Blockchain.Equihash.Configuration;
using Miningcore.Configuration;
using Xunit;

namespace Miningcore.Tests.Blockchain.Equihash;

public class RogueZAddressCheckTests
{
    private static PoolConfig ZecPool(bool usesZCashFormat, bool? paymentEnabled, string zAddress)
    {
        var pc = new PoolConfig
        {
            Id = "zec1",
            Enabled = true,
            Address = "t1YL2DadRKfxo6fM89CeGes1A1Gxbekq5WG",
            Template = new EquihashCoinTemplate { Symbol = "ZEC", UsesZCashAddressFormat = usesZCashFormat },
        };
        if(paymentEnabled.HasValue)
            pc.PaymentProcessing = new PoolPaymentProcessingConfig { Enabled = paymentEnabled.Value };
        if(zAddress != null)
            pc.Extra = new Dictionary<string, object> { ["z-address"] = zAddress };
        return pc;
    }

    private static EquihashPoolConfigExtra Extra(PoolConfig pc) =>
        pc.Extra == null ? null : new EquihashPoolConfigExtra { ZAddress = pc.Extra["z-address"] as string };

    // Rogue pool config: paymentProcessing.enabled=false (cluster and pool), no z-address, t1 pool address
    [Theory]
    [InlineData(null)]
    [InlineData(false)]
    public void Not_Required_When_Pool_Payment_Processing_Off(bool? enabled)
    {
        var pc = ZecPool(true, enabled, null);
        Assert.False(EquihashPool.RogueZAddressRequired(pc, Extra(pc)));
    }

    [Fact]
    public void Still_Required_When_Pool_Payment_Processing_On_And_No_ZAddress()
    {
        var pc = ZecPool(true, true, null);
        Assert.True(EquihashPool.RogueZAddressRequired(pc, Extra(pc)));
    }

    [Fact]
    public void Not_Required_When_ZAddress_Configured()
    {
        var pc = ZecPool(true, true, "zs1examplezaddress");
        Assert.False(EquihashPool.RogueZAddressRequired(pc, Extra(pc)));
    }

    [Fact]
    public void Not_Required_For_Coins_Without_ZCash_Address_Format()
    {
        var pc = ZecPool(false, true, null);
        Assert.False(EquihashPool.RogueZAddressRequired(pc, Extra(pc)));
    }
}
