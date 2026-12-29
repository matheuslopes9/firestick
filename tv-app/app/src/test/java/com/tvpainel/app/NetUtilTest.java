package com.tvpainel.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class NetUtilTest {

    @Test
    public void localNetwork_winsOverMobileDataAndVpn() {
        for (String local : new String[]{"wlan0", "eth0"}) {
            for (String other : new String[]{"rmnet_data0", "rmnet0", "ccmni1", "tun0", "v4-rmnet0"}) {
                assertTrue(local + " x " + other,
                        NetUtil.interfaceRank(local) < NetUtil.interfaceRank(other));
            }
        }
    }

    @Test
    public void unknownInterface_staysInTheMiddle() {
        assertEquals(1, NetUtil.interfaceRank("br0"));
    }
}
