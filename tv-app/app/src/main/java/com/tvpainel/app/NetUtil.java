package com.tvpainel.app;

import android.util.Log;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.util.Collections;

final class NetUtil {

    private static final String TAG = "NetUtil";

    private NetUtil() {
    }

    /** Primeiro IPv4 privado da TV (Wi-Fi ou Ethernet), ou "?" se não houver rede. */
    static String localIpv4() {
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback()) {
                    continue;
                }
                for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                    if (addr instanceof Inet4Address && addr.isSiteLocalAddress()) {
                        return addr.getHostAddress();
                    }
                }
            }
        } catch (SocketException e) {
            Log.w(TAG, "Não foi possível listar interfaces de rede", e);
        }
        return "?";
    }
}
