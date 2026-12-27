# Skeler Labs WireGuard-over-TCP relay helper (Windows).
# Generated for session __SESSION_ID__: this file carries a per-session relay
# token, so do not share it.
#
# The lab page wraps this script in a double-click skeler-<lab>-relay-windows.cmd
# launcher because downloaded .ps1 files are blocked by the default execution
# policy. To run it directly instead:
#   powershell -ExecutionPolicy Bypass -File .\skeler-relay-windows.ps1
# Keep the window open; it listens on UDP 127.0.0.1:__LOCAL_PORT__ and tunnels
# those datagrams over TCP to the hub.
param(
    [string]$BindAddress = "127.0.0.1",
    [int]$LocalPort = __LOCAL_PORT__,
    [string]$RelayEndpoint = "__RELAY_ENDPOINT__",
    [string]$SessionId = "__SESSION_ID__",
    [string]$RelayToken = "__RELAY_TOKEN__"
)

$ErrorActionPreference = "Stop"

$source = @'
using System;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

public static class SkelerWgRelay
{
    private static UdpClient _udp = null;
    private static TcpClient _tcp = null;
    private static NetworkStream _stream = null;
    private static readonly object _streamLock = new object();
    private static readonly object _clientLock = new object();
    private static IPEndPoint _lastClient = null;

    public static void Run(string bindAddress, int localPort, string relayEndpoint, string sessionId, string token)
    {
        IPAddress bindIp;
        if (!IPAddress.TryParse(bindAddress, out bindIp))
        {
            bindIp = IPAddress.Loopback;
        }
        _udp = new UdpClient(new IPEndPoint(bindIp, localPort));
        Console.WriteLine("[skeler-relay] listening on udp " + bindIp + ":" + localPort + " -> tcp " + relayEndpoint);
        Console.WriteLine("[skeler-relay] keep this window open, then import and connect the TCP relay WireGuard config");

        Thread pump = new Thread(PumpUdp);
        pump.IsBackground = true;
        pump.Start();

        int split = relayEndpoint.LastIndexOf(':');
        if (split <= 0)
        {
            Console.WriteLine("[skeler-relay] invalid relay endpoint");
            return;
        }
        string host = relayEndpoint.Substring(0, split).Trim('[', ']');
        int port = int.Parse(relayEndpoint.Substring(split + 1));

        while (true)
        {
            TcpClient tcp = null;
            NetworkStream stream = null;
            DateTime openedAt = DateTime.UtcNow;
            try
            {
                tcp = new TcpClient();
                tcp.NoDelay = true;
                tcp.SendTimeout = 5000;
                IAsyncResult ar = tcp.BeginConnect(host, port, null, null);
                if (!ar.AsyncWaitHandle.WaitOne(10000))
                {
                    throw new TimeoutException("connect timed out");
                }
                tcp.EndConnect(ar);
                stream = tcp.GetStream();
                byte[] auth = Encoding.UTF8.GetBytes(sessionId + " " + token + "\n");
                stream.Write(auth, 0, auth.Length);
                stream.Flush();
                openedAt = DateTime.UtcNow;
                lock (_streamLock)
                {
                    _stream = stream;
                    _tcp = tcp;
                }
                Console.WriteLine("[skeler-relay] relay link open to " + relayEndpoint);

                byte[] header = new byte[2];
                while (true)
                {
                    if (!ReadExact(stream, header, 2))
                    {
                        break;
                    }
                    int len = (header[0] << 8) | header[1];
                    if (len <= 0 || len > 65535)
                    {
                        break;
                    }
                    byte[] payload = new byte[len];
                    if (!ReadExact(stream, payload, len))
                    {
                        break;
                    }
                    IPEndPoint client;
                    lock (_clientLock)
                    {
                        client = _lastClient;
                    }
                    if (client != null)
                    {
                        try
                        {
                            _udp.Send(payload, payload.Length, client);
                        }
                        catch (Exception)
                        {
                        }
                    }
                }
                if ((DateTime.UtcNow - openedAt).TotalMilliseconds < 1500)
                {
                    Console.WriteLine("[skeler-relay] relay rejected or closed immediately - the session may have expired; download a fresh helper from the lab page");
                }
                else
                {
                    Console.WriteLine("[skeler-relay] relay closed; reconnecting");
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("[skeler-relay] relay error: " + ex.Message + "; reconnecting");
            }
            finally
            {
                lock (_streamLock)
                {
                    if (_stream == stream)
                    {
                        _stream = null;
                        _tcp = null;
                    }
                }
                if (tcp != null)
                {
                    try { tcp.Close(); } catch (Exception) { }
                }
            }
            Thread.Sleep(2000);
        }
    }

    private static bool ReadExact(NetworkStream stream, byte[] buffer, int count)
    {
        int offset = 0;
        while (offset < count)
        {
            int n;
            try
            {
                n = stream.Read(buffer, offset, count - offset);
            }
            catch (Exception)
            {
                return false;
            }
            if (n <= 0)
            {
                return false;
            }
            offset += n;
        }
        return true;
    }

    private static void PumpUdp()
    {
        while (true)
        {
            try
            {
                _udp.Client.ReceiveTimeout = 1000;
                IPEndPoint remote = new IPEndPoint(IPAddress.Any, 0);
                byte[] data = _udp.Receive(ref remote);
                lock (_clientLock)
                {
                    _lastClient = remote;
                }
                if (data == null || data.Length == 0 || data.Length > 65535)
                {
                    continue;
                }
                NetworkStream stream;
                lock (_streamLock)
                {
                    stream = _stream;
                }
                if (stream == null)
                {
                    continue;
                }
                byte[] frame = new byte[2 + data.Length];
                frame[0] = (byte)((data.Length >> 8) & 0xFF);
                frame[1] = (byte)(data.Length & 0xFF);
                Buffer.BlockCopy(data, 0, frame, 2, data.Length);
                lock (_streamLock)
                {
                    if (_stream == stream)
                    {
                        try
                        {
                            stream.Write(frame, 0, frame.Length);
                            stream.Flush();
                        }
                        catch (Exception)
                        {
                        }
                    }
                }
            }
            catch (SocketException sex)
            {
                if (sex.SocketErrorCode == SocketError.TimedOut || sex.SocketErrorCode == SocketError.ConnectionReset)
                {
                    continue;
                }
                Thread.Sleep(50);
            }
            catch (Exception)
            {
                Thread.Sleep(50);
            }
        }
    }
}
'@

if (-not ("SkelerWgRelay" -as [type])) {
    Add-Type -TypeDefinition $source -Language CSharp
}

[SkelerWgRelay]::Run($BindAddress, $LocalPort, $RelayEndpoint, $SessionId, $RelayToken)
