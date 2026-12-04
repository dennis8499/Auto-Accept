using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal static class ChatLauncher
{
    private const uint SnapshotProcesses = 2;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry
    {
        public uint Size;
        public uint Usage;
        public uint ProcessId;
        public UIntPtr DefaultHeapId;
        public uint ModuleId;
        public uint ThreadCount;
        public uint ParentProcessId;
        public int BasePriority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string Executable;
    }

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    private static extern SafeFileHandle CreateToolhelp32Snapshot(uint flags, uint processId);

    [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int Process32FirstW(SafeFileHandle snapshot, ref ProcessEntry entry);

    [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int Process32NextW(SafeFileHandle snapshot, ref ProcessEntry entry);

    private sealed class Bridge
    {
        public string codePath { get; set; }
        public string codexPath { get; set; }
    }

    private static uint ParentProcessId(int processId)
    {
        using (SafeFileHandle snapshot = CreateToolhelp32Snapshot(SnapshotProcesses, 0))
        {
            if (snapshot.IsInvalid) return 0;
            var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf(typeof(ProcessEntry)) };
            for (int found = Process32FirstW(snapshot, ref entry); found != 0;
                found = Process32NextW(snapshot, ref entry))
            {
                if (entry.ProcessId == processId) return entry.ParentProcessId;
            }
        }
        return 0;
    }

    private static string QuoteArgument(string value)
    {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char character in value)
        {
            if (character == '\\')
            {
                slashes++;
                continue;
            }
            if (character == '"') result.Append('\\', slashes + 1);
            result.Append('\\', slashes);
            result.Append(character);
            slashes = 0;
        }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }

    private static async Task CopyInput(Process child)
    {
        Stream source = Console.OpenStandardInput();
        using (Stream destination = child.StandardInput.BaseStream)
        {
            var buffer = new byte[8192];
            int count;
            while ((count = await source.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false)) != 0)
            {
                await destination.WriteAsync(buffer, 0, count).ConfigureAwait(false);
                await destination.FlushAsync().ConfigureAwait(false);
            }
        }
    }

    private static void StopOnError(Task copy, Process child)
    {
        copy.ContinueWith(failed =>
        {
            // Closing the private input pipe also stops the relay and its App Server.
            var ignored = failed.Exception;
            try { if (!child.HasExited) child.Kill(); }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
        }, TaskContinuationOptions.OnlyOnFaulted);
    }

    private static int Main(string[] args)
    {
        try
        {
            string directory = AppDomain.CurrentDomain.BaseDirectory;
            var bridge = new JavaScriptSerializer().Deserialize<Bridge>(
                File.ReadAllText(Path.Combine(directory, "bridge.json"), Encoding.UTF8));
            string relay = Path.Combine(directory, "chatRelay.js");
            bool useRelay = File.Exists(relay) && File.Exists(bridge.codePath);
            var start = new ProcessStartInfo
            {
                FileName = useRelay ? bridge.codePath : bridge.codexPath,
                Arguments = (useRelay ? QuoteArgument(relay) + " " : "") + string.Join(" ", Array.ConvertAll(args, QuoteArgument)),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            if (useRelay)
            {
                using (Process current = Process.GetCurrentProcess())
                {
                    start.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1";
                    start.EnvironmentVariables["CODEX_AUTO_ACCEPT_CHAT_LAUNCHER_PID"] = current.Id.ToString();
                    start.EnvironmentVariables["CODEX_AUTO_ACCEPT_CHAT_HOST_PID"] = ParentProcessId(current.Id).ToString();
                }
            }
            using (Process child = Process.Start(start))
            {
                StopOnError(CopyInput(child), child);
                Task output = child.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput());
                Task error = child.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
                StopOnError(output, child);
                StopOnError(error, child);
                child.WaitForExit();
                Task.WaitAll(output, error);
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("Codex Auto-Accept: launcher could not start (" + error.GetType().Name
                + "). Restore the Codex Chat setting.");
            return 1;
        }
    }
}
