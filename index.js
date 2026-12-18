const fs = require("fs")
const path = require("path")
const os = require("os")
const readline = require("readline")
const readlinePromises = require("readline/promises")
const { execFileSync } = require("child_process")
const { Readable } = require("stream")
const { pipeline } = require("stream/promises")

const aviutlDir = path.join(process.env.ProgramData || "C:\\ProgramData", "aviutl2")
const installDir = path.join(process.env.ProgramFiles || "C:\\Program Files", "aviutl2")
const pluginDir = path.join(aviutlDir, "Plugin")
const languageDir = path.join(aviutlDir, "Language")
const configPath = path.join(aviutlDir, "aviutl2.ini")

const aviutlUrl = "https://spring-fragrance.mints.ne.jp/aviutl/AviUtl2_v2.1.22_setup.exe"
const mp4ExporterUrl = "https://apps.esugo.net/aviutl2-mp4exporter/releases/MP4Exporter_1.0.1.zip"
const englishUrl = "https://raw.githubusercontent.com/aviutl2/aviutl2_community_translation/main/locales/community_en.aul2"

const headers = {
    "User-Agent": "Sono-AviUtl"
}

const ask = async function (rl, question) {
    const answer = (await rl.question(question)).trim().toLowerCase()
    return answer == "y" || answer == "yes"
}

const powershell = function (command, env = {}) {
    execFileSync("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$ErrorActionPreference = 'Stop'; ${command}`
    ], {
        stdio: "inherit",
        env: { ...process.env, ...env }
    })
}

const isAdmin = function () {
    const result = execFileSync("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)"
    ], { encoding: "utf8", windowsHide: true })

    return result.trim().toLowerCase() == "true"
}

const elevate = function () {
    console.log("Requesting administrator privileges...")

    powershell(
        "$p = Start-Process -FilePath $env:SONO_NODE -ArgumentList ('\"' + $env:SONO_SCRIPT + '\"') -Verb RunAs -WorkingDirectory $env:SONO_CWD -Wait -PassThru; exit $p.ExitCode",
        {
            SONO_NODE: process.execPath,
            SONO_SCRIPT: path.resolve(__filename),
            SONO_CWD: process.cwd()
        }
    )
}

const checkAviutlClosed = function () {
    const tasks = execFileSync("tasklist.exe", [
        "/FI", "IMAGENAME eq aviutl2.exe", "/FO", "CSV", "/NH"
    ], { encoding: "utf8", windowsHide: true })

    if (/^"aviutl2\.exe",/im.test(tasks)) {
        throw new Error("Close AviUtl2 before running the installer")
    }
}

const download = async function (url, destination) {
    console.log(`Downloading ${path.basename(destination)}...`)

    const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(600000)
    })

    if (!response.ok) {
        throw new Error(`Download failed: HTTP ${response.status}`)
    }

    if (!response.body) {
        throw new Error("Download returned an empty response")
    }

    const total = Number(response.headers.get("content-length")) || 0
    const start = Date.now()

    let downloaded = 0
    let lastUpdate = 0

    const update = function () {
        if (!process.stdout.isTTY) return

        const elapsed = Math.max((Date.now() - start) / 1000, 0.001)
        const speed = (downloaded / elapsed / 1024 / 1024).toFixed(2)
        const currentMB = (downloaded / 1024 / 1024).toFixed(2)

        readline.clearLine(process.stdout, 0)
        readline.cursorTo(process.stdout, 0)

        if (total > 0) {
            const progress = Math.min(downloaded / total, 1)
            const percentage = (progress * 100).toFixed(1)
            const totalMB = (total / 1024 / 1024).toFixed(2)
            const width = 30
            const filled = Math.floor(progress * width)
            const bar = "█".repeat(filled) + "░".repeat(width - filled)

            process.stdout.write(
                `[${bar}] ${percentage}% | ${currentMB}/${totalMB} MB | ${speed} MB/s`
            )
        } else {
            process.stdout.write(`${currentMB} MB | ${speed} MB/s`)
        }
    }

    const stream = Readable.fromWeb(response.body)

    stream.on("data", chunk => {
        downloaded += chunk.length

        if (Date.now() - lastUpdate >= 100) {
            lastUpdate = Date.now()
            update()
        }
    })

    try {
        await pipeline(stream, fs.createWriteStream(destination))

        if (downloaded == 0) {
            throw new Error("Downloaded file is empty")
        }

        update()
        console.log(process.stdout.isTTY ? "" : `${downloaded} bytes received`)
        console.log(`Downloaded ${path.basename(destination)}`)
    } catch (error) {
        if (process.stdout.isTTY) process.stdout.write("\n")
        fs.rmSync(destination, { force: true })
        throw error
    }
}

const getRelease = async function (repo, patterns) {
    const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: {
            ...headers,
            "Accept": "application/vnd.github+json"
        },
        signal: AbortSignal.timeout(30000)
    })

    if (!response.ok) {
        throw new Error(`Failed to fetch ${repo}: HTTP ${response.status}`)
    }

    const release = await response.json()

    if (!Array.isArray(release.assets)) {
        throw new Error(`Invalid release for ${repo}`)
    }

    for (const pattern of patterns) {
        const asset = release.assets.find(asset => pattern.test(asset.name))

        if (asset && asset.browser_download_url) {
            console.log(`Found ${asset.name}`)
            return asset.browser_download_url
        }
    }

    throw new Error(`Could not find a compatible release for ${repo}`)
}

const extract = function (file, destination) {
    fs.mkdirSync(destination, { recursive: true })

    powershell(
        "Expand-Archive -LiteralPath $env:SONO_ARCHIVE -DestinationPath $env:SONO_DESTINATION -Force",
        {
            SONO_ARCHIVE: file,
            SONO_DESTINATION: destination
        }
    )
}

const findFile = function (directory, filename) {
    const files = fs.readdirSync(directory, { withFileTypes: true })

    for (const file of files) {
        const filePath = path.join(directory, file.name)

        if (file.isDirectory()) {
            const result = findFile(filePath, filename)

            if (result) {
                return result
            }
        } else if (file.name.toLowerCase() == filename.toLowerCase()) {
            return filePath
        }
    }

    return null
}

const checkBinary = function (file) {
    const fd = fs.openSync(file, "r")

    try {
        const magic = Buffer.alloc(2)

        if (fs.readSync(fd, magic, 0, 2, 0) != 2 || magic.toString("ascii") != "MZ") {
            throw new Error(`Invalid Windows binary: ${path.basename(file)}`)
        }
    } finally {
        fs.closeSync(fd)
    }
}

const installAviutl = async function (tmpDir, force) {
    const locations = [
        path.join(installDir, "aviutl2.exe"),
        path.join(aviutlDir, "aviutl2.exe")
    ]

    if (!force && locations.some(location => fs.existsSync(location))) {
        console.log("AviUtl is already installed")
        return
    }

    const setupPath = path.join(tmpDir, "aviutl2_setup.exe")

    await download(aviutlUrl, setupPath)
    checkBinary(setupPath)

    console.log("Installing AviUtl...")

    execFileSync(setupPath, [
        "-L",
        "-S",
        "-I",
        installDir
    ], { stdio: "inherit" })

    if (!fs.existsSync(path.join(installDir, "aviutl2.exe"))) {
        throw new Error("AviUtl installation could not be verified")
    }

    console.log("Installed AviUtl")
}

const installPlugin = async function (tmpDir, name, filename, getUrl, force) {
    const destination = path.join(pluginDir, filename)

    if (!force && fs.existsSync(destination)) {
        console.log(`${name} is already installed`)
        return
    }

    console.log(`Installing ${name}...`)

    const zipPath = path.join(tmpDir, `${filename}.zip`)
    const extractPath = path.join(tmpDir, filename)

    await download(await getUrl(), zipPath)

    extract(zipPath, extractPath)

    const file = findFile(extractPath, filename)

    if (!file) {
        throw new Error(`Could not find ${filename}`)
    }

    checkBinary(file)
    fs.copyFileSync(file, destination)

    console.log(`Installed ${name}`)
}

const installEnglish = async function (tmpDir, force) {
    const destination = path.join(languageDir, "community_en.aul2")

    if (!force && fs.existsSync(destination)) {
        console.log("English translation is already installed")
        return
    }

    const file = path.join(tmpDir, "community_en.aul2")

    await download(englishUrl, file)
    fs.copyFileSync(file, destination)

    console.log("Installed English translation")
}

const setConfig = function (lines, section, key, value) {
    let index = lines.findIndex(line => {
        return line.trim().toLowerCase() == `[${section.toLowerCase()}]`
    })

    if (index == -1) {
        if (lines[lines.length - 1] != "") {
            lines.push("")
        }

        lines.push(`[${section}]`, `${key}=${value}`)
        return
    }

    let found = false

    for (let i = index + 1; i < lines.length; i++) {
        const line = lines[i].trim()

        if (line.startsWith("[")) {
            break
        }

        const property = line.split("=")[0].trim()

        if (property.toLowerCase() == key.toLowerCase()) {
            lines[i] = `${key}=${value}`
            found = true
        }
    }

    if (!found) {
        lines.splice(index + 1, 0, `${key}=${value}`)
    }
}

const configureAviutl = function () {
    checkAviutlClosed()
    console.log("Configuring AviUtl...")

    fs.mkdirSync(aviutlDir, { recursive: true })

    // Preserve the original bytes of unrelated INI entries.
    let config = fs.existsSync(configPath) ? fs.readFileSync(configPath) : Buffer.alloc(0)
    let encoding = "latin1"
    let bom = Buffer.alloc(0)

    if (config.subarray(0, 3).equals(Buffer.from([0xEF, 0xBB, 0xBF]))) {
        bom = config.subarray(0, 3)
        config = config.subarray(3)
    } else if (config.subarray(0, 2).equals(Buffer.from([0xFF, 0xFE]))) {
        bom = config.subarray(0, 2)
        config = config.subarray(2)
        encoding = "utf16le"
    } else if (config.includes(0)) {
        throw new Error("Unsupported INI encoding; configuration was not changed")
    }

    const original = config.toString(encoding)
    const newline = original.includes("\r\n") || !original.includes("\n") ? "\r\n" : "\n"
    const lines = original.split(/\r?\n/)

    setConfig(lines, "Translate", "Language", "community_en")
    setConfig(lines, "Edit", "ProjectVideoRate", "60")
    setConfig(lines, "Edit", "ProjectVideoScale", "1")

    if (fs.existsSync(configPath)) {
        fs.copyFileSync(configPath, `${configPath}.${Date.now()}.bak`)
    }

    fs.writeFileSync(configPath, Buffer.concat([
        bom,
        Buffer.from(lines.join(newline), encoding)
    ]))

    console.log("Default language: English")
    console.log("Default frame rate: 60 FPS")
    console.log("AviUtl configured")
}

const installJapaneseLocale = function () {
    console.log("Installing Japanese basic language support...")

    powershell(
        "$cap = 'Language.Basic~~~ja-JP~0.0.1.0'; if ((Get-WindowsCapability -Online -Name $cap).State -ne 'Installed') { Add-WindowsCapability -Online -Name $cap }"
    )

    console.log("Setting system locale to Japanese...")
    powershell("Set-WinSystemLocale -SystemLocale ja-JP")

    console.log("Restart Windows to apply the system locale")
}

const main = async function () {
    const rl = readlinePromises.createInterface({
        input: process.stdin,
        output: process.stdout
    })

    let tmpDir = null

    try {
        console.log("Sono-AviUtl Installer\n")

        if (!await ask(rl, "Install AviUtl and plugins? (y/n): ")) {
            console.log("Installation cancelled")
            return
        }

        const force = await ask(rl, "Overwrite existing installations? (y/n): ")
        const japanese = await ask(rl,
            "Install Japanese basic language support and change system locale? (y/n): "
        )

        checkAviutlClosed()

        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sono-aviutl-"))

        await installAviutl(tmpDir, force)

        fs.mkdirSync(pluginDir, { recursive: true })
        fs.mkdirSync(languageDir, { recursive: true })

        await installPlugin(
            tmpDir,
            "L-SMASH Works",
            "lwinput.aui2",
            async () => {
                return await getRelease("Mr-Ojii/L-SMASH-Works-Auto-Builds", [
                    /_Mr-Ojii_vimeo\.zip$/i,
                    /_vimeo\.zip$/i
                ])
            },
            force
        )

        await installPlugin(
            tmpDir,
            "MP4Exporter",
            "MP4Exporter.auo2",
            async () => mp4ExporterUrl,
            force
        )

        await installEnglish(tmpDir, force)

        configureAviutl()

        if (japanese) {
            installJapaneseLocale()
        }

        console.log("\nInstallation complete")
    } catch (error) {
        console.error("\nInstallation failed:", error.message)
        process.exitCode = 1
    } finally {
        if (tmpDir) {
            try {
                fs.rmSync(tmpDir, {
                    recursive: true,
                    force: true,
                    maxRetries: 3,
                    retryDelay: 1000
                })
            } catch (error) {
                console.warn(`Failed to remove ${tmpDir}: ${error.message}`)
            }
        }

        try {
            await rl.question("\nPress Enter to exit...")
        } finally {
            rl.close()
        }
    }
}

if (process.platform != "win32") {
    console.error("This installer only supports Windows")
    process.exitCode = 1
} else {
    try {
        if (!isAdmin()) {
            elevate()
        } else {
            main().catch(error => {
                console.error(error)
                process.exitCode = 1
            })
        }
    } catch (error) {
        console.error("Could not start installer:", error.message)
        process.exitCode = 1
    }
}
