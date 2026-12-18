const fs = require("fs")
const path = require("path")
const os = require("os")
const readline = require("readline")
const readlinePromises = require("readline/promises")
const { execFileSync } = require("child_process")
const { Readable } = require("stream")
const { pipeline } = require("stream/promises")

const aviutlDir = path.join(process.env.ProgramData || "C:\\ProgramData", "aviutl2")
const pluginDir = path.join(aviutlDir, "Plugin")
const languageDir = path.join(aviutlDir, "Language")
const configPath = path.join(aviutlDir, "aviutl2.conf")

const aviutlUrl = "https://spring-fragrance.mints.ne.jp/aviutl/AviUtl2_v2.1.9_setup.exe"
const mp4ExporterUrl = "https://apps.esugo.net/aviutl2-mp4exporter/releases/MP4Exporter_1.0.1.zip"
const englishUrl = "https://raw.githubusercontent.com/aviutl2/aviutl2_community_translation/main/locales/community_en.aul2"

const headers = {
    "User-Agent": "Sono-AviUtl"
}

const ask = async function (rl, question) {
    let answer = await rl.question(question)
    answer = answer.trim().toLowerCase()
    return answer == "y" || answer == "yes"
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
        const elapsed = Math.max((Date.now() - start) / 1000, 0.001)
        const speed = (downloaded / elapsed / 1024 / 1024).toFixed(2)
        const currentMB = (downloaded / 1024 / 1024).toFixed(2)

        if (!process.stdout.isTTY) return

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
            process.stdout.write(
                `${currentMB} MB | ${speed} MB/s`
            )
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

        update()

        if (process.stdout.isTTY) {
            process.stdout.write("\n")
        }

        console.log(`Downloaded ${path.basename(destination)}`)
    } catch (error) {
        if (process.stdout.isTTY) {
            process.stdout.write("\n")
        }

        fs.rmSync(destination, { force: true })

        throw error
    }
}

const getRelease = async function (repo, pattern) {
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

    const asset = release.assets.find(asset => pattern.test(asset.name))

    if (!asset || !asset.browser_download_url) {
        throw new Error(`Could not find a compatible release for ${repo}`)
    }

    console.log(`Found ${asset.name}`)

    return asset.browser_download_url
}

const powershell = function (command, env = {}) {
    execFileSync("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$ErrorActionPreference = 'Stop'; ${command}`
    ], {
        stdio: "inherit",
        env: {
            ...process.env,
            ...env
        }
    })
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
    const files = fs.readdirSync(directory, {
        withFileTypes: true
    })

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

const installAviutl = async function (tmpDir, force) {
    const locations = [
        path.join(aviutlDir, "aviutl2.exe"),
        path.join(process.env.ProgramFiles || "C:\\Program Files", "aviutl2", "aviutl2.exe")
    ]

    if (!force && locations.some(location => fs.existsSync(location))) {
        console.log("AviUtl is already installed")
        return
    }

    const setupPath = path.join(tmpDir, "aviutl2_setup.exe")

    await download(aviutlUrl, setupPath)

    console.log("Installing AviUtl...")

    execFileSync(setupPath, [
        "/VERYSILENT",
        "/SUPPRESSMSGBOXES",
        "/NORESTART"
    ], {
        stdio: "inherit"
    })

    console.log("AviUtl installer finished")
}

const installPlugin = async function (tmpDir, name, filename, getUrl, force) {
    const destination = path.join(pluginDir, filename)

    if (fs.existsSync(destination) && !force) {
        console.log(`${name} is already installed`)
        return
    }

    console.log(`Installing ${name}...`)

    const zipPath = path.join(tmpDir, `${filename}.zip`)
    const extractPath = path.join(tmpDir, filename)

    const url = await getUrl()

    await download(url, zipPath)

    extract(zipPath, extractPath)

    const file = findFile(extractPath, filename)

    if (!file) {
        throw new Error(`Could not find ${filename}`)
    }

    fs.copyFileSync(file, destination)

    console.log(`Installed ${name}`)
}

const installJapaneseLocale = function () {
    console.log("Installing Japanese language support...")

    powershell(
        "Add-WindowsCapability -Online -Name Language.Basic~~~ja-JP~0.0.1.0"
    )

    console.log("Setting system locale to Japanese...")

    powershell("Set-WinSystemLocale -SystemLocale ja-JP")

    console.log("Restart Windows to apply the system locale")
}

const configureAviutl = function () {
    console.log("Configuring AviUtl...")

    let config = ""

    if (fs.existsSync(configPath)) {
        config = fs.readFileSync(configPath, "utf8")

        fs.copyFileSync(configPath, `${configPath}.bak`)
    }

    const lines = config.split(/\r?\n/)

    let section = lines.findIndex(line => {
        return line.trim().toLowerCase() == "[aviutl2]"
    })

    if (section == -1) {
        section = lines.length
        lines.push("[aviutl2]")
    }

    const settings = {
        Language: '"English"',
        FPS: "60"
    }

    for (const key in settings) {
        let found = false

        for (let i = section + 1; i < lines.length; i++) {
            const line = lines[i].trim()

            if (line.startsWith("[")) {
                break
            }

            const property = line.split("=")[0].trim()

            if (property.toLowerCase() == key.toLowerCase()) {
                lines[i] = `${key}=${settings[key]}`
                found = true
            }
        }

        if (!found) {
            lines.splice(section + 1, 0, `${key}=${settings[key]}`)
        }
    }

    fs.writeFileSync(configPath, lines.join("\r\n"), "utf8")

    console.log("AviUtl configured")
}

const installEnglish = async function (tmpDir, force) {
    const destination = path.join(languageDir, "community_en.aul2")

    if (fs.existsSync(destination) && !force) {
        console.log("English translation is already installed")
        return
    }

    console.log("Installing English translation...")

    const file = path.join(tmpDir, "community_en.aul2")

    await download(englishUrl, file)

    fs.copyFileSync(file, destination)

    console.log("Installed English translation")
}

const main = async function () {
    if (process.platform != "win32") {
        throw new Error("This installer only supports Windows")
    }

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
        const japanese = await ask(rl, "Install Japanese language support and change system locale? (y/n): ")

        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sono-aviutl-"))

        await installAviutl(tmpDir, force)

        fs.mkdirSync(pluginDir, { recursive: true })
        fs.mkdirSync(languageDir, { recursive: true })

        await installPlugin(
            tmpDir,
            "L-SMASH Works",
            "lwinput.aui2",
            async () => {
                return await getRelease(
                    "Mr-Ojii/L-SMASH-Works-Auto-Builds",
                    /_vimeo\.zip$/i
                )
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
                console.warn(`Failed to remove ${tmpDir}`)
            }
        }

        try {
            await rl.question("\nPress Enter to exit...")
        } finally {
            rl.close()
        }
    }
}

const isAdmin = function () {
    try {
        execFileSync("fltmc.exe", [], {
            stdio: "ignore",
            windowsHide: true
        })

        return true
    } catch {
        return false
    }
}

const elevate = function () {
    console.log("Requesting administrator privileges...")

    execFileSync("powershell.exe", [
        "-NoProfile",
        "-Command",
        "Start-Process -FilePath $env:SONO_NODE -ArgumentList ('\"' + $env:SONO_SCRIPT + '\"') -Verb RunAs -WorkingDirectory $env:SONO_CWD"
    ], {
        stdio: "inherit",
        env: {
            ...process.env,
            SONO_NODE: process.execPath,
            SONO_SCRIPT: path.resolve(__filename),
            SONO_CWD: process.cwd()
        }
    })
}

if (process.platform != "win32") {
    console.error("This installer only supports Windows")
    process.exitCode = 1
} else if (!isAdmin()) {
    try {
        elevate()
    } catch (error) {
        console.error("Could not obtain administrator privileges")
        process.exitCode = 1
    }
} else {
    main().catch(error => {
        console.error(error)
        process.exitCode = 1
    })
}