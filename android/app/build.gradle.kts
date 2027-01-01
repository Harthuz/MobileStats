plugins {
    id("com.android.application")
}

android {
    namespace = "com.mobilestats.monitor"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.mobilestats.monitor"
        // Android 10+: eventos de tela e bloqueio.
        minSdk = 29
        targetSdk = 36
        versionCode = 2
        versionName = "0.2.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Mesma assinatura da versão 0.1.0: atualiza sem perder os dados nem o token.
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    // A interface é a mesma do painel web; os arquivos são copiados na compilação.
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("web"))

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

val copyWeb by tasks.registering(Sync::class) {
    from("../../server/dashboard")
    into(layout.buildDirectory.dir("web"))
}
tasks.named("preBuild") { dependsOn(copyWeb) }
