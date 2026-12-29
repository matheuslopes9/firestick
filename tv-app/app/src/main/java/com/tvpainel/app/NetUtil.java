package com.tvpainel.app;

import android.util.Log;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.util.Collections;
import java.util.Locale;

final class NetUtil {

    private static final String TAG = "NetUtil";

    private NetUtil() {
    }

    /**
     * Preferência da interface: cabo e Wi-Fi primeiro; dados móveis e VPN por último,
     * porque nesses endereços o PC da rede local não alcança o aparelho.
     */
    static int interfaceRank(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.startsWith("eth") || lower.startsWith("wlan")) {
            return 0;
        }
        for (String prefix : new String[]{"rmnet", "ccmni", "pdp", "wwan", "v4-", "tun", "ppp", "dummy"}) {
            if (lower.startsWith(prefix)) {
                return 2;
            }
        }
        return 1;
    }

    /** IPv4 privado do aparelho na rede local, ou "?" se não houver rede. */
    static String localIpv4() {
        String best = "?";
        int bestRank = Integer.MAX_VALUE;
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback()) {
                    continue;
                }
                int rank = interfaceRank(nif.getName());
                if (rank >= bestRank) {
                    continue;
                }
                for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                    if (addr instanceof Inet4Address && addr.isSiteLocalAddress()) {
                        best = addr.getHostAddress();
                        bestRank = rank;
                        break;
                    }
                }
            }
        } catch (SocketException e) {
            Log.w(TAG, "Não foi possível listar interfaces de rede", e);
        }
        return best;
    }
}
