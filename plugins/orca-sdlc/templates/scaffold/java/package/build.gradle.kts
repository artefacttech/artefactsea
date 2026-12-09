// Draft profile. The code standard keeps the sources in src/modules, src/shared,
// src/entrypoints and src/generated, and the tests in src/test.
plugins {
    java
    application
}

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(21)
    }
}

repositories {
    mavenCentral()
}

dependencies {
    testImplementation(platform("org.junit:junit-bom:6.1.3"))
    testImplementation("org.junit.jupiter:junit-jupiter")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
    testImplementation("com.tngtech.archunit:archunit:1.5.1")
}

dependencyLocking {
    lockAllConfigurations()
}

sourceSets {
    main {
        java {
            setSrcDirs(listOf("src"))
            exclude("test/**")
        }
    }
    test {
        java {
            setSrcDirs(listOf("src/test"))
        }
    }
}

application {
    mainClass = "entrypoints.{{DEPLOYABLE_SNAKE}}.Main"
}

tasks.test {
    useJUnitPlatform()
    exclude("**/*IT.class")
}

val integrationTest by tasks.registering(Test::class) {
    description = "Runs the integration tests, named *IT."
    useJUnitPlatform()
    testClassesDirs = sourceSets.test.get().output.classesDirs
    classpath = sourceSets.test.get().runtimeClasspath
    include("**/*IT.class")
    failOnNoDiscoveredTests = false
}
